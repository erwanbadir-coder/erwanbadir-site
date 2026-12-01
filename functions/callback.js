// Cloudflare Pages Function — reçoit le retour de GitHub, échange le code
// contre un jeton d'accès, puis le renvoie à l'admin (Sveltia CMS).
// Route : /callback
//
// Durcissements :
//  - le jeton n'est renvoyé qu'aux ORIGINES DE CONFIANCE (fini le postMessage à '*') ;
//  - liste blanche d'utilisateurs GitHub optionnelle (variable ALLOWED_GH_USERS).
export async function onRequest(context) {
  const { request, env } = context;
  const url = new URL(request.url);

  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");

  // state anti-CSRF via le cookie posé par /auth
  const cookie = request.headers.get("Cookie") || "";
  const csrf = cookie
    .split(";")
    .map((s) => s.trim())
    .find((s) => s.startsWith("csrf="))
    ?.slice("csrf=".length);

  if (!code || !state || !csrf || state !== csrf) {
    return htmlMessage(env, "error", { error: "État invalide (CSRF). Réessaie la connexion." });
  }

  // échange code -> access_token
  const tokenRes = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      "User-Agent": "erwanbadir-cms",
    },
    body: JSON.stringify({
      client_id: env.GITHUB_CLIENT_ID,
      client_secret: env.GITHUB_CLIENT_SECRET,
      code,
    }),
  });

  const data = await tokenRes.json();
  if (!data || !data.access_token) {
    return htmlMessage(env, "error", { error: (data && data.error) || "Échec de l'obtention du jeton." });
  }

  // Liste blanche d'utilisateurs (activée seulement si ALLOWED_GH_USERS est défini,
  // ex. "erwanbadir-coder"). Sinon, l'accès reste limité par les droits du repo.
  const allowUsers = (env.ALLOWED_GH_USERS || "")
    .split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (allowUsers.length) {
    const who = await fetch("https://api.github.com/user", {
      headers: {
        Authorization: `token ${data.access_token}`,
        "User-Agent": "erwanbadir-cms",
        Accept: "application/vnd.github+json",
      },
    });
    const user = await who.json();
    const login = ((user && user.login) || "").toLowerCase();
    if (!login || !allowUsers.includes(login)) {
      return htmlMessage(env, "error", { error: "Compte GitHub non autorisé." });
    }
  }

  return htmlMessage(env, "success", { token: data.access_token, provider: "github" });
}

// Origines autorisées à recevoir le jeton (surchargeable via ALLOWED_ORIGINS).
function allowedOrigins(env) {
  const extra = (env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean);
  return extra.length ? extra : [
    "https://erwanbadir.com",
    "https://www.erwanbadir.com",
    "https://erwanbadir-site.pages.dev",
  ];
}

function htmlMessage(env, status, result) {
  const payload = JSON.stringify(result);
  const allowed = JSON.stringify(allowedOrigins(env));
  const html = `<!doctype html><html><head><meta charset="utf-8"></head><body>
<script>
  (function () {
    var ALLOWED = ${allowed};
    function trusted(origin) {
      if (ALLOWED.indexOf(origin) !== -1) return true;
      // previews Cloudflare Pages : <hash>.erwanbadir-site.pages.dev
      return /^https:\\/\\/[a-z0-9-]+\\.erwanbadir-site\\.pages\\.dev$/.test(origin);
    }
    function receiveMessage(e) {
      if (!trusted(e.origin)) return;        // ne répond qu'aux origines de confiance
      if (!window.opener) return;
      window.opener.postMessage('authorization:github:${status}:' + ${JSON.stringify(payload)}, e.origin);
      window.removeEventListener('message', receiveMessage, false);
    }
    window.addEventListener('message', receiveMessage, false);
    // handshake envoyé uniquement aux origines de confiance (plus de '*')
    if (window.opener) {
      ALLOWED.forEach(function (o) { try { window.opener.postMessage('authorizing:github', o); } catch (_) {} });
    }
  })();
</script>
<p>Connexion en cours… tu peux fermer cette fenêtre si elle ne se ferme pas seule.</p>
</body></html>`;
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Set-Cookie": "csrf=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0",
    },
  });
}
