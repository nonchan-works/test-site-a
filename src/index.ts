// Worker の入口
// 限定公開中：すべてのリクエストがここに来て、合言葉（パスワード）が合った人にだけページを返す
// 合言葉は Cloudflare に秘密情報 SITE_PASSWORD として登録する（ソースには書かない）
// 公開に戻すときは、このファイルの「限定公開」の部分と wrangler.jsonc の run_worker_first を元に戻す

// ---- 限定公開（合言葉）----
async function sha256(text: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  let diff = a.length ^ b.length;
  for (let i = 0; i < a.length && i < b.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

// 合言葉の入力ページで合言葉が合うと、30日間有効の Cookie を渡す。
// Cookie の中身は「期限.署名」。署名の鍵は合言葉なので、合言葉を変えると全員が入力し直しになる
const COOKIE = "eddies_auth";
const MAX_AGE = 60 * 60 * 24 * 30;

async function samePassword(given: string, password: string): Promise<boolean> {
  return sameBytes(await sha256(given), await sha256(password));
}

async function sign(text: string, password: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(password), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(text)));
  return Array.from(mac, (b) => b.toString(16).padStart(2, "0")).join("");
}

// SITE_PASSWORD が未登録なら誰も通さない
async function isAllowed(request: Request, password: string | undefined): Promise<boolean> {
  if (!password) return false;
  const value = (request.headers.get("Cookie") ?? "").match(new RegExp("(?:^|;\\s*)" + COOKIE + "=(\\d+)\\.([0-9a-f]{64})"));
  if (!value || Number(value[1]) < Date.now()) return false;
  return samePassword(value[2], await sign(value[1], password));
}

// 合言葉の入力ページ。LINE などのアプリ内ブラウザでも表示できるよう、普通の HTML にする
function loginPage(message: string): Response {
  const html = `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>エディーズ｜合言葉の入力</title>
<style>
  body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center; background: #0a0f2c; color: #fff; font-family: sans-serif; }
  form { width: min(20rem, 88vw); text-align: center; }
  input, button { box-sizing: border-box; width: 100%; margin-top: 1rem; padding: .85rem; border: 0; border-radius: .375rem; font-size: 1rem; }
  button { background: #29a8f0; color: #0a0f2c; font-weight: 700; }
  p { color: #ffb703; }
</style>
</head>
<body>
<form method="post" action="/login">
  <h1>エディーズ</h1>
  <label for="password">合言葉を入力してください</label>
  <input id="password" name="password" type="password" required autocomplete="current-password" autocapitalize="off">
  <button type="submit">開く</button>
  <p role="alert">${message}</p>
</form>
</body>
</html>`;
  return new Response(html, {
    status: 401,
    headers: { "Content-Type": "text/html; charset=UTF-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow" },
  });
}

async function login(request: Request, password: string): Promise<Response> {
  let given: unknown = "";
  try {
    given = (await request.formData()).get("password");
  } catch {
    given = "";
  }
  if (typeof given !== "string" || !(await samePassword(given, password))) {
    return loginPage("合言葉が違います");
  }
  const expires = String(Date.now() + MAX_AGE * 1000);
  return new Response(null, {
    status: 303,
    headers: {
      Location: "/",
      "Set-Cookie": `${COOKIE}=${expires}.${await sign(expires, password)}; Path=/; Max-Age=${MAX_AGE}; HttpOnly; Secure; SameSite=Lax`,
      "Cache-Control": "no-store",
    },
  });
}

export default {
  async fetch(request, env): Promise<Response> {
    // 限定公開：合言葉が合わなければ、ページも画像も API も一切返さない
    const password = (env as { SITE_PASSWORD?: string }).SITE_PASSWORD;
    if (password && request.method === "POST" && new URL(request.url).pathname === "/login") {
      return login(request, password);
    }
    if (!(await isAllowed(request, password))) {
      return loginPage(password ? "" : "準備中です");
    }

    const url = new URL(request.url);

    // 動作確認用。システムを作るときは、ここに API を追加していく
    if (url.pathname === "/api/health") {
      return Response.json({ ok: true });
    }

    if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
      return Response.json({ error: "Not Found" }, { status: 404 });
    }

    // 管理画面はまだ無い。作るときは、必ず認証を付けてからここで処理する
    // （認証前に public/ のファイルを返さないよう、今は 404 にしておく）
    if (url.pathname === "/admin" || url.pathname.startsWith("/admin/")) {
      return new Response("Not Found", { status: 404 });
    }

    // 合言葉が合った人にだけ、public/ のページや画像を返す
    const res = await env.ASSETS.fetch(request);
    const out = new Response(res.body, res);
    out.headers.set("X-Robots-Tag", "noindex, nofollow");
    out.headers.set("Cache-Control", "private, no-store");
    return out;
  },
} satisfies ExportedHandler<Env>;
