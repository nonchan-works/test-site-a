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

// Basic 認証の合言葉を確認する（ユーザー名は何でもよい）。SITE_PASSWORD が未登録なら誰も通さない
async function isAllowed(request: Request, password: string | undefined): Promise<boolean> {
  if (!password) return false;
  const header = request.headers.get("Authorization") ?? "";
  if (!header.startsWith("Basic ")) return false;
  let given = "";
  try {
    const decoded = new TextDecoder().decode(Uint8Array.from(atob(header.slice(6)), (c) => c.charCodeAt(0)));
    given = decoded.slice(decoded.indexOf(":") + 1);
  } catch {
    return false;
  }
  return sameBytes(await sha256(given), await sha256(password));
}

// テストのための一時解除：この時刻を過ぎると、自動で合言葉が必要に戻る
const OPEN_UNTIL = Date.parse("2026-12-27T16:31:00+09:00");

export default {
  async fetch(request, env): Promise<Response> {
    // 限定公開：合言葉が合わなければ、ページも画像も API も一切返さない
    const password = (env as { SITE_PASSWORD?: string }).SITE_PASSWORD;
    if (Date.now() >= OPEN_UNTIL && !(await isAllowed(request, password))) {
      return new Response(password ? "合言葉が必要です" : "準備中です", {
        status: 401,
        headers: {
          "WWW-Authenticate": 'Basic realm="Eddies (limited preview)", charset="UTF-8"',
          "Content-Type": "text/plain; charset=UTF-8",
          "Cache-Control": "no-store",
          "X-Robots-Tag": "noindex, nofollow",
        },
      });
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
