require("dotenv").config();
const crypto = require("crypto");
const path = require("path");
const express = require("express");

const app = express();
const PORT = Number(process.env.PORT || 3000);
const SESSION_SECRET = process.env.SESSION_SECRET || "dev_only_change_me_in_production";
const COOKIE_NAME = "dino_discord_session";
const STATE_COOKIE = "dino_oauth_state";

const ISLEPILOT_API_BASE = (process.env.ISLEPILOT_API_BASE || "https://islepilot.eu/api/v1").replace(/\/$/, "");
const ISLEPILOT_API_KEY = process.env.ISLEPILOT_API_KEY || "";

const VIP_PACKAGES = [
  { code: "VIP1", name: "VIP 1", price: 150000 },
  { code: "VIP2", name: "VIP 2", price: 300000 },
  { code: "VIP3", name: "VIP 3", price: 450000 },
];

app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

// === LƯU TRẠNG THÁI GIAO DỊCH SEPAY WEBHOOK (IN-MEMORY CHỐNG TRÙNG + REALTIME STATUS) ===
const processedWebhookIds = new Set();
const recentPaymentsByDiscordId = new Map(); // discordId -> Array<{ txId, pkgCode, pkgName, amount, content, at }>

function parseVipTransfer(content) {
  if (!content) return null;
  const match = String(content).match(/\b(VIP[123])\s*[-_:]?\s*(\d{17,20})\b/i);
  if (!match) return null;
  const pkgCode = match[1].toUpperCase();
  const pkg = VIP_PACKAGES.find((p) => p.code === pkgCode);
  return { pkgCode, pkg, discordId: match[2] };
}

async function notifyDiscordWebhook(record) {
  const url = process.env.DISCORD_WEBHOOK_URL;
  if (!url) return;
  try {
    await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        embeds: [
          {
            title: `✅ Thanh Toán Thành Công — ${record.pkgName}`,
            color: 0xf97316,
            fields: [
              { name: "Discord", value: `<@${record.discordId}> (\`${record.discordId}\`)`, inline: true },
              { name: "Gói VIP", value: record.pkgName, inline: true },
              { name: "Số tiền", value: `${Number(record.amount).toLocaleString("vi-VN")}đ`, inline: true },
              { name: "Nội dung CK", value: `\`${record.content}\``, inline: false },
              { name: "Mã GD SePay", value: `\`${record.txId}\``, inline: true },
            ],
            timestamp: record.at,
          },
        ],
      }),
    });
  } catch (err) {
    console.error("[Discord Webhook] Lỗi gửi thông báo:", err.message);
  }
}

// === TIỆN ÍCH COOKIE SESSION (CHO DISCORD OAUTH2 TÙY CHỌN) ===
function parseCookies(req) {
  const header = req.headers.cookie || "";
  const out = {};
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx > 0) {
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      out[k] = decodeURIComponent(v);
    }
  }
  return out;
}

function signPayload(obj) {
  const data = Buffer.from(JSON.stringify(obj), "utf8").toString("base64url");
  const sig = crypto.createHmac("sha256", SESSION_SECRET).update(data).digest("base64url");
  return `${data}.${sig}`;
}

function verifyPayload(token) {
  if (!token || !token.includes(".")) return null;
  const [data, sig] = token.split(".");
  const expected = crypto.createHmac("sha256", SESSION_SECRET).update(data).digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    return JSON.parse(Buffer.from(data, "base64url").toString("utf8"));
  } catch {
    return null;
  }
}

function getSessionUser(req) {
  const cookies = parseCookies(req);
  const payload = verifyPayload(cookies[COOKIE_NAME]);
  if (!payload || !payload.discordId) return null;
  if (payload.exp && Date.now() > payload.exp) return null;
  return payload;
}

function cookieFlags(maxAgeSec) {
  const isHttps = String(process.env.BASE_URL || "").startsWith("https://");
  return `Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${isHttps ? "; Secure" : ""}`;
}

function isDiscordOAuthEnabled() {
  return Boolean(
    process.env.DISCORD_CLIENT_ID &&
    process.env.DISCORD_CLIENT_SECRET &&
    process.env.DISCORD_CLIENT_ID !== "your_discord_client_id"
  );
}

// === TIỆN ÍCH GỌI ISLEPILOT PLAYER API ===
async function islePilotGet(endpointPath) {
  if (!ISLEPILOT_API_KEY || ISLEPILOT_API_KEY === "ipa_your_islepilot_api_key") {
    throw new Error("Chưa cấu hình ISLEPILOT_API_KEY trong file .env");
  }
  const res = await fetch(`${ISLEPILOT_API_BASE}${endpointPath}`, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${ISLEPILOT_API_KEY}`,
      "X-Api-Key": ISLEPILOT_API_KEY,
      Accept: "application/json",
    },
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`IslePilot API lỗi ${res.status}: ${text.slice(0, 180)}`);
  }
  return res.json();
}

function extractDiscordId(item) {
  if (!item || typeof item !== "object") return null;
  const candidates = [
    item.discordId,
    item.discord_id,
    item.discordUserId,
    item.discord?.id,
    item.discord?.discordId,
    item.discordLink?.discordId,
    item.linkedDiscord?.id,
    item.linkedDiscord?.discordId,
    typeof item.linkedDiscord === "string" ? item.linkedDiscord : null,
  ];
  for (const val of candidates) {
    if (val && /^\d{17,20}$/.test(String(val).trim())) {
      return String(val).trim();
    }
  }
  return null;
}

function extractDiscordName(item) {
  if (!item || typeof item !== "object") return null;
  return (
    item.discordUsername ||
    item.discordName ||
    item.discord?.username ||
    item.discord?.tag ||
    item.discordLink?.username ||
    item.linkedDiscord?.username ||
    null
  );
}

function normalizePlayerRecord(item) {
  if (!item || typeof item !== "object") return null;
  const steamId = String(item.steamId || item.steam_id || item.eosId || "").trim();
  const name = String(item.name || item.playerName || item.inGameName || item.username || steamId || "Unknown").trim();
  const discordId = extractDiscordId(item);
  const discordName = extractDiscordName(item);
  return { steamId, name, discordId, discordName };
}

function unwrapArray(json) {
  if (Array.isArray(json)) return json;
  if (Array.isArray(json?.data)) return json.data;
  if (Array.isArray(json?.players)) return json.players;
  if (Array.isArray(json?.links)) return json.links;
  if (Array.isArray(json?.items)) return json.items;
  if (json?.data && typeof json.data === "object") return [json.data];
  if (json?.player && typeof json.player === "object") return [json.player];
  if (json && typeof json === "object" && (json.steamId || json.steam_id || json.discordId || json.discord_id || json.name)) {
    return [json];
  }
  return [];
}

// === API TRA CỨU NGƯỜI CHƠI QUA ISLEPILOT PLAYER API (STEAMID / TÊN GAME -> DISCORD ID) ===
app.get("/api/lookup-player", async (req, res) => {
  try {
    const query = String(req.query.q || "").trim();
    if (!query || query.length < 2) {
      return res.status(400).json({ error: "Vui lòng nhập SteamID64 hoặc tên nhân vật trong game (tối thiểu 2 ký tự)." });
    }

    const isSteamId = /^7656119\d{10}$/.test(query);
    const results = [];

    if (isSteamId) {
      // 1) Thử lấy chi tiết player trực tiếp theo SteamID64
      try {
        const playerJson = await islePilotGet(`/players/${encodeURIComponent(query)}`);
        const items = unwrapArray(playerJson);
        for (const raw of items) {
          const norm = normalizePlayerRecord(raw);
          if (norm) results.push(norm);
        }
      } catch {
        // Fallback sang /discord-links hoặc /players?search=
      }

      // 2) Nếu chưa có Discord ID, tra thêm /discord-links?steamId=...
      if (results.length === 0 || !results[0].discordId) {
        try {
          const linkJson = await islePilotGet(`/discord-links?steamId=${encodeURIComponent(query)}`);
          const links = unwrapArray(linkJson);
          for (const raw of links) {
            const norm = normalizePlayerRecord(raw);
            if (norm && norm.discordId) {
              if (results.length > 0) {
                results[0].discordId = norm.discordId;
                results[0].discordName = results[0].discordName || norm.discordName;
              } else {
                results.push({ ...norm, steamId: norm.steamId || query });
              }
              break;
            }
          }
        } catch {
          // Bỏ qua nếu endpoint không có quyền hoặc không trả kết quả
        }
      }
    }

    // 3) Tìm theo /players?online=false&search= (cho tìm theo tên HOẶC fallback khi tìm SteamID64 chưa có kết quả)
    if (!isSteamId || results.length === 0) {
      const searchJson = await islePilotGet(`/players?online=false&search=${encodeURIComponent(query)}`);
      const items = unwrapArray(searchJson).slice(0, 8);
      for (const raw of items) {
        const norm = normalizePlayerRecord(raw);
        if (norm) results.push(norm);
      }
    }

    // Lọc bỏ kết quả trùng steamId
    const dedup = [];
    const seen = new Set();
    for (const r of results) {
      const key = r.steamId || r.discordId || r.name;
      if (!seen.has(key)) {
        seen.add(key);
        dedup.push(r);
      }
    }

    return res.json({ players: dedup });
  } catch (err) {
    console.error("[IslePilot Lookup] Error:", err.message);
    return res.status(500).json({ error: err.message || "Không thể tra cứu thông tin người chơi từ IslePilot." });
  }
});

// === DISCORD OAUTH2 (TÙY CHỌN) ===
app.get("/auth/discord", (req, res) => {
  if (!isDiscordOAuthEnabled()) {
    return res.status(400).send("Discord OAuth2 chưa được bật trong .env");
  }
  const redirectUri =
    process.env.DISCORD_REDIRECT_URI ||
    `${process.env.BASE_URL || `http://localhost:${PORT}`}/auth/discord/callback`;

  const state = crypto.randomBytes(16).toString("hex");
  res.setHeader("Set-Cookie", `${STATE_COOKIE}=${encodeURIComponent(state)}; ${cookieFlags(300)}`);

  const params = new URLSearchParams({
    client_id: process.env.DISCORD_CLIENT_ID,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: "identify",
    state,
  });

  res.redirect(`https://discord.com/oauth2/authorize?${params.toString()}`);
});

app.get("/auth/discord/callback", async (req, res) => {
  try {
    const { code, state } = req.query;
    const cookies = parseCookies(req);

    if (!code || !state || state !== cookies[STATE_COOKIE]) {
      return res.status(400).send("Phiên đăng nhập Discord không hợp lệ hoặc đã hết hạn.");
    }

    const redirectUri =
      process.env.DISCORD_REDIRECT_URI ||
      `${process.env.BASE_URL || `http://localhost:${PORT}`}/auth/discord/callback`;

    const tokenRes = await fetch("https://discord.com/api/oauth2/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: process.env.DISCORD_CLIENT_ID,
        client_secret: process.env.DISCORD_CLIENT_SECRET,
        grant_type: "authorization_code",
        code: String(code),
        redirect_uri: redirectUri,
      }),
    });

    if (!tokenRes.ok) {
      return res.status(500).send("Không thể xác thực với Discord.");
    }

    const tokenData = await tokenRes.json();
    const userRes = await fetch("https://discord.com/api/users/@me", {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
    });
    if (!userRes.ok) {
      return res.status(500).send("Không lấy được thông tin tài khoản Discord.");
    }

    const user = await userRes.json();
    const avatarUrl = user.avatar
      ? `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.png?size=128`
      : `https://cdn.discordapp.com/embed/avatars/${Number(BigInt(user.id) % 6n)}.png`;

    const sessionToken = signPayload({
      discordId: user.id,
      username: user.global_name || user.username,
      avatarUrl,
      exp: Date.now() + 7 * 24 * 60 * 60 * 1000,
    });

    res.setHeader("Set-Cookie", [
      `${COOKIE_NAME}=${encodeURIComponent(sessionToken)}; ${cookieFlags(7 * 24 * 3600)}`,
      `${STATE_COOKIE}=; Path=/; HttpOnly; Max-Age=0`,
    ]);
    res.redirect("/");
  } catch (err) {
    console.error("[OAuth2] Callback error:", err);
    res.status(500).send("Đã xảy ra lỗi khi đăng nhập Discord.");
  }
});

app.get("/auth/logout", (req, res) => {
  res.setHeader("Set-Cookie", `${COOKIE_NAME}=; Path=/; HttpOnly; Max-Age=0`);
  res.redirect("/");
});

// === API CÔNG KHAI CHO FRONTEND ===
app.get("/api/config", (req, res) => {
  res.json({
    bankCode: process.env.SEPAY_BANK_CODE || "BIDV",
    bankDisplay: process.env.SEPAY_BANK_DISPLAY || "BIDV",
    accountNumber: process.env.SEPAY_ACCOUNT_NUMBER || "96247190204SINH",
    accountOwner: process.env.SEPAY_ACCOUNT_OWNER || "LUONG KHANH SINH",
    packages: VIP_PACKAGES,
    discordOAuthEnabled: isDiscordOAuthEnabled(),
  });
});

app.get("/api/me", (req, res) => {
  const user = getSessionUser(req);
  if (!user) return res.json({ authenticated: false, user: null });
  return res.json({ authenticated: true, user });
});

// === 6. SEPAY WEBHOOK NHẬN THÔNG BÁO GIAO DỊCH TỨC THÌ ===
app.post("/hooks/sepay-payment", async (req, res) => {
  try {
    const expectedKey = (process.env.SEPAY_WEBHOOK_API_KEY || "").trim();
    if (expectedKey) {
      const authHeader = String(req.headers.authorization || "").trim();
      const valid =
        authHeader === `Apikey ${expectedKey}` ||
        authHeader === `Bearer ${expectedKey}` ||
        authHeader === expectedKey;
      if (!valid) {
        return res.status(401).json({ success: false, message: "Unauthorized webhook key" });
      }
    }

    const body = req.body || {};
    const txId = String(body.id || body.referenceCode || Date.now());
    const transferType = String(body.transferType || body.transfer_type || "in").toLowerCase();
    const amount = Number(body.transferAmount ?? body.amount_in ?? 0);
    const content = String(body.content || body.transaction_content || "").trim();

    if (transferType !== "in") {
      return res.status(200).json({ success: true, ignored: "not_incoming" });
    }

    if (processedWebhookIds.has(txId)) {
      return res.status(200).json({ success: true, duplicate: true });
    }
    processedWebhookIds.add(txId);

    const parsed = parseVipTransfer(content);
    if (!parsed || !parsed.pkg) {
      console.log(`[SePay Webhook] Bỏ qua GD ${txId} (không khớp cú pháp VIP): "${content}"`);
      return res.status(200).json({ success: true, matched: false });
    }

    if (amount < parsed.pkg.price) {
      console.warn(`[SePay Webhook] GD ${txId} thiếu tiền: nhận ${amount}đ < ${parsed.pkg.price}đ (${parsed.pkgCode} - ${parsed.discordId})`);
      return res.status(200).json({ success: true, matched: true, status: "insufficient_amount" });
    }

    const record = {
      txId,
      pkgCode: parsed.pkg.code,
      pkgName: parsed.pkg.name,
      discordId: parsed.discordId,
      amount,
      content,
      at: new Date().toISOString(),
    };

    const list = recentPaymentsByDiscordId.get(parsed.discordId) || [];
    list.unshift(record);
    recentPaymentsByDiscordId.set(parsed.discordId, list.slice(0, 10));

    console.log(`[SePay Webhook] ✅ Xác nhận ${record.pkgCode} (${amount}đ) cho Discord ID ${record.discordId}`);
    await notifyDiscordWebhook(record);

    return res.status(200).json({ success: true, matched: true, record });
  } catch (err) {
    console.error("[SePay Webhook] Lỗi xử lý:", err.message);
    return res.status(500).json({ success: false, error: err.message });
  }
});

// === 7. API KIỂM TRA TRẠNG THÁI THANH TOÁN REALTIME CHO TRANG WEB ===
app.get("/api/payment-status", (req, res) => {
  const discordId = String(req.query.discordId || "").trim();
  if (!/^\d{17,20}$/.test(discordId)) {
    return res.json({ payments: [] });
  }
  return res.json({ payments: recentPaymentsByDiscordId.get(discordId) || [] });
});

app.listen(PORT, () => {
  console.log(`[Web] Đang chạy tại ${process.env.BASE_URL || `http://localhost:${PORT}`}`);
});
