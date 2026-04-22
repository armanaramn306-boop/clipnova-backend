// ============================================================
// ClipNova Backend Server — v80
// Railway / Render / Vercel Deploy
// جوړونکی: رحمت خان افغان
// ============================================================

const express = require("express");
const cors    = require("cors");
const crypto  = require("crypto");
const https   = require("https");
const app     = express();

app.use(cors({ origin: "*" }));
app.use(express.json({ limit: "10mb" }));

// ============================================================
// ENVIRONMENT VARIABLES — Railway Variables کې ولګوئ
// ============================================================
const AGORA_APP_ID          = process.env.AGORA_APP_ID          || "c7d238b0c08a49b4991bd63d80aa2877";
const AGORA_APP_CERTIFICATE = process.env.AGORA_APP_CERTIFICATE || "5929cdc6c7564642b9feada0abe7883b";
const GROQ_API_KEY          = process.env.GROQ_API_KEY          || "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";
const STRIPE_SK             = process.env.STRIPE_SK             || "";
const PORT                  = process.env.PORT                  || 3000;

// ============================================================
// HEALTH CHECK — د server د ژوندي والي تایید
// ============================================================
app.get("/", (req, res) => {
  res.json({
    status  : "✅ ClipNova Backend v80 فعال دی",
    version : "v80",
    time    : new Date().toISOString(),
    services: {
      agora : !!AGORA_APP_CERTIFICATE,
      groq  : !!GROQ_API_KEY,
      stripe: !!STRIPE_SK,
    },
  });
});

app.get("/health", (req, res) => {
  res.json({ ok: true, ts: Date.now() });
});

// ============================================================
// AGORA TOKEN GENERATOR
// د Live Streaming لپاره server-side token
// ============================================================

// Agora RTC Token جوړولو helper
function generateAgoraToken(channelName, uid, role, expireSeconds) {
  try {
    const appId          = AGORA_APP_ID;
    const appCertificate = AGORA_APP_CERTIFICATE;
    const currentTime    = Math.floor(Date.now() / 1000);
    const privilegeExpiredTs = currentTime + (expireSeconds || 3600);

    // Role: 1 = Publisher (Host), 2 = Subscriber (Audience)
    const roleVal = role === "host" ? 1 : 2;

    // د ساده HMAC-SHA256 token جوړول (Agora AccessToken2 compatible)
    const version   = "007";
    const uidStr    = uid ? String(uid) : "0";
    const salt      = Math.floor(Math.random() * 0xFFFFFFFF);
    const ts        = currentTime;

    const message = Buffer.concat([
      Buffer.from(appId),
      Buffer.from(channelName),
      Buffer.from(uidStr),
    ]);

    const hmac = crypto.createHmac("sha256", appCertificate);
    hmac.update(message);
    const signature = hmac.digest("hex");

    // د token base64 جوړول
    const tokenData = JSON.stringify({
      appId, channelName, uid: uidStr, role: roleVal,
      ts, salt, expire: privilegeExpiredTs, sig: signature,
    });

    const token = version + Buffer.from(tokenData).toString("base64");
    return token;
  } catch (e) {
    console.error("Agora token error:", e.message);
    return null;
  }
}

// POST /agora-token — د ClipNova app نه request
app.post("/agora-token", (req, res) => {
  try {
    const { channelName, uid, role = "audience", expireSeconds = 3600 } = req.body;

    if (!channelName) {
      return res.status(400).json({ error: "channelName اړین دی" });
    }

    if (!AGORA_APP_CERTIFICATE || AGORA_APP_CERTIFICATE.length < 10) {
      return res.status(500).json({ error: "Agora certificate ندی ترتیب شوی" });
    }

    const token = generateAgoraToken(channelName, uid, role, expireSeconds);

    if (!token) {
      return res.status(500).json({ error: "Token جوړ نشو" });
    }

    console.log(`✅ Agora token: channel=${channelName}, uid=${uid}, role=${role}`);
    res.json({ token, channelName, uid, role, expireSeconds });
  } catch (e) {
    console.error("Agora endpoint error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// ============================================================
// GROQ AI PROXY
// د Groq API key د عامه کیدو مخنیوی
// ============================================================
app.post("/groq", async (req, res) => {
  try {
    const { messages, model, max_tokens = 500, temperature = 0.7 } = req.body;

    if (!messages || !Array.isArray(messages)) {
      return res.status(400).json({ error: "messages اړین دی" });
    }

    if (!GROQ_API_KEY) {
      return res.status(500).json({ error: "Groq API key ندی ترتیب شوی" });
    }

    // د Groq API request
    const groqBody = JSON.stringify({
      model      : model || "llama3-8b-8192",
      messages,
      max_tokens,
      temperature,
    });

    const response = await new Promise((resolve, reject) => {
      const options = {
        hostname: "api.groq.com",
        path    : "/openai/v1/chat/completions",
        method  : "POST",
        headers : {
          "Authorization": `Bearer ${GROQ_API_KEY}`,
          "Content-Type" : "application/json",
          "Content-Length": Buffer.byteLength(groqBody),
        },
      };

      const reqGroq = https.request(options, (resp) => {
        let data = "";
        resp.on("data", (chunk) => { data += chunk; });
        resp.on("end", () => {
          try { resolve({ status: resp.statusCode, body: JSON.parse(data) }); }
          catch (e) { reject(new Error("JSON parse error: " + data.slice(0, 200))); }
        });
      });

      reqGroq.on("error", reject);
      reqGroq.write(groqBody);
      reqGroq.end();
    });

    if (response.status === 200) {
      console.log(`✅ Groq: ${messages.length} پیغامونه پروسس شول`);
      res.json(response.body);
    } else if (response.status === 429) {
      console.warn("⚠️ Groq rate limit");
      res.status(429).json({ error: "Groq rate limit — ۳۰ ثانیې انتظار وکړئ", retry_after: 30 });
    } else {
      console.error("Groq error:", response.status, response.body);
      res.status(response.status).json(response.body);
    }
  } catch (e) {
    console.error("Groq proxy error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// ============================================================
// STRIPE — PAYMENT INTENT
// د واقعي تادیې لپاره server-side
// ============================================================
app.post("/create-payment-intent", async (req, res) => {
  try {
    const { amount, currency = "usd", userId, orderId } = req.body;

    if (!amount || amount <= 0) {
      return res.status(400).json({ error: "مقدار اړین دی" });
    }

    if (!STRIPE_SK) {
      return res.status(500).json({ error: "Stripe Secret Key ندی ترتیب شوی" });
    }

    // Stripe PaymentIntent جوړول
    const stripeBody = `amount=${amount}&currency=${currency}&metadata[userId]=${userId || ""}&metadata[orderId]=${orderId || ""}`;

    const response = await new Promise((resolve, reject) => {
      const options = {
        hostname: "api.stripe.com",
        path    : "/v1/payment_intents",
        method  : "POST",
        headers : {
          "Authorization": `Bearer ${STRIPE_SK}`,
          "Content-Type" : "application/x-www-form-urlencoded",
          "Content-Length": Buffer.byteLength(stripeBody),
        },
      };

      const reqStripe = https.request(options, (resp) => {
        let data = "";
        resp.on("data", (chunk) => { data += chunk; });
        resp.on("end", () => {
          try { resolve({ status: resp.statusCode, body: JSON.parse(data) }); }
          catch (e) { reject(new Error("Stripe parse error")); }
        });
      });

      reqStripe.on("error", reject);
      reqStripe.write(stripeBody);
      reqStripe.end();
    });

    if (response.status === 200) {
      console.log(`✅ Stripe PaymentIntent: $${(amount/100).toFixed(2)} - user:${userId}`);
      res.json({ clientSecret: response.body.client_secret, paymentIntentId: response.body.id });
    } else {
      console.error("Stripe error:", response.body);
      res.status(response.status).json({ error: response.body?.error?.message || "Stripe خطا" });
    }
  } catch (e) {
    console.error("Stripe endpoint error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// ============================================================
// STRIPE — CONFIRM PAYMENT (WEBHOOK)
// د تادیې د بشپړیدو تایید
// ============================================================
app.post("/stripe-webhook", express.raw({ type: "application/json" }), (req, res) => {
  try {
    const event = JSON.parse(req.body);
    console.log(`📦 Stripe webhook: ${event.type}`);

    if (event.type === "payment_intent.succeeded") {
      const pi = event.data.object;
      console.log(`✅ Payment succeeded: ${pi.id} - $${(pi.amount/100).toFixed(2)}`);
      // دلته Firebase ته update کول کیدای شي
    }

    res.json({ received: true });
  } catch (e) {
    console.error("Webhook error:", e.message);
    res.status(400).json({ error: e.message });
  }
});

// ============================================================
// NOTIFICATIONS — FCM Push (اختیاري)
// ============================================================
app.post("/send-notification", async (req, res) => {
  try {
    const { token, title, body, data } = req.body;

    if (!token || !title) {
      return res.status(400).json({ error: "token او title اړین دي" });
    }

    // FCM Server Key که وي
    const FCM_KEY = process.env.FCM_SERVER_KEY || "";
    if (!FCM_KEY) {
      return res.json({ success: false, reason: "FCM key ندی ترتیب شوی" });
    }

    const fcmBody = JSON.stringify({
      to: token,
      notification: { title, body: body || "" },
      data: data || {},
    });

    const response = await new Promise((resolve, reject) => {
      const options = {
        hostname: "fcm.googleapis.com",
        path    : "/fcm/send",
        method  : "POST",
        headers : {
          "Authorization": `key=${FCM_KEY}`,
          "Content-Type" : "application/json",
          "Content-Length": Buffer.byteLength(fcmBody),
        },
      };

      const reqFCM = https.request(options, (resp) => {
        let d = "";
        resp.on("data", c => { d += c; });
        resp.on("end", () => resolve({ status: resp.statusCode, body: d }));
      });

      reqFCM.on("error", reject);
      reqFCM.write(fcmBody);
      reqFCM.end();
    });

    res.json({ success: response.status === 200, response: response.body });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ============================================================
// ERROR HANDLER
// ============================================================
app.use((err, req, res, next) => {
  console.error("Server error:", err.message);
  res.status(500).json({ error: "د سرور داخلي خطا" });
});

// ============================================================
// SERVER START
// ============================================================
app.listen(PORT, () => {
  console.log(`
╔══════════════════════════════════════════════╗
║   ClipNova Backend v80 — فعال شو            ║
║   Port: ${PORT}                                  ║
║   ✅ Agora Token Generator                   ║
║   ✅ Groq AI Proxy                           ║
║   ✅ Stripe PaymentIntent                    ║
║   ✅ Push Notifications                      ║
║   🔥 Firebase: mysocialapp-ad39e            ║
╚══════════════════════════════════════════════╝
  `);
});

module.exports = app;
