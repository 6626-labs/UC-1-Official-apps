// Key Vault: provider presets, key recognition and .env parsing. Pure
// functions, shared by the page and by the Node tests (keyvault/jstest).
(function (root) {
  "use strict";

  // A preset gives a new secret its fields and environment variable names.
  // Tiles are plain coloured monograms, never the providers' logos.
  function f(label, env, secret, extra) {
    var o = { label: label, env: env, secret: secret !== false };
    if (extra) for (var k in extra) o[k] = extra[k];
    return o;
  }
  var providers = [
    { id: "openai", name: "OpenAI", mono: "OA", hue: 160, fields: [f("API key", "OPENAI_API_KEY"), f("Organization ID", "OPENAI_ORG_ID", false, { optional: true })] },
    { id: "anthropic", name: "Anthropic", mono: "An", hue: 22, fields: [f("API key", "ANTHROPIC_API_KEY")] },
    { id: "google-ai", name: "Google AI / Gemini", mono: "Gm", hue: 220, fields: [f("API key", "GEMINI_API_KEY")], alt: ["GOOGLE_API_KEY", "GOOGLE_AI_API_KEY"] },
    { id: "aws", name: "AWS", mono: "AW", hue: 32, fields: [f("Access key ID", "AWS_ACCESS_KEY_ID", false), f("Secret access key", "AWS_SECRET_ACCESS_KEY"), f("Session token", "AWS_SESSION_TOKEN", true, { optional: true }), f("Region", "AWS_REGION", false, { optional: true, placeholder: "us-east-1" })], alt: ["AWS_DEFAULT_REGION"] },
    { id: "gcp-sa", name: "Google Cloud service account", mono: "GC", hue: 205, fields: [f("Service account JSON", "GOOGLE_CREDENTIALS", true, { multiline: true })], alt: ["GOOGLE_APPLICATION_CREDENTIALS_JSON", "GCP_SERVICE_ACCOUNT_KEY"] },
    { id: "azure", name: "Azure", mono: "Az", hue: 200, fields: [f("Tenant ID", "AZURE_TENANT_ID", false), f("Client ID", "AZURE_CLIENT_ID", false), f("Client secret", "AZURE_CLIENT_SECRET"), f("Subscription ID", "AZURE_SUBSCRIPTION_ID", false, { optional: true })] },
    { id: "github", name: "GitHub token", mono: "GH", hue: 260, fields: [f("Token", "GITHUB_TOKEN")], alt: ["GH_TOKEN", "GITHUB_PAT"] },
    { id: "gitlab", name: "GitLab token", mono: "GL", hue: 14, fields: [f("Token", "GITLAB_TOKEN")], alt: ["GL_TOKEN", "CI_JOB_TOKEN"] },
    { id: "stripe", name: "Stripe", mono: "St", hue: 248, fields: [f("Publishable key", "STRIPE_PUBLISHABLE_KEY", false), f("Secret key", "STRIPE_SECRET_KEY"), f("Webhook signing secret", "STRIPE_WEBHOOK_SECRET", true, { optional: true })], alt: ["NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY"] },
    { id: "cloudflare", name: "Cloudflare", mono: "CF", hue: 28, fields: [f("API token", "CLOUDFLARE_API_TOKEN"), f("Account ID", "CLOUDFLARE_ACCOUNT_ID", false, { optional: true })], alt: ["CF_API_TOKEN"] },
    { id: "twilio", name: "Twilio", mono: "Tw", hue: 352, fields: [f("Account SID", "TWILIO_ACCOUNT_SID", false), f("Auth token", "TWILIO_AUTH_TOKEN")] },
    { id: "sendgrid", name: "SendGrid", mono: "SG", hue: 196, fields: [f("API key", "SENDGRID_API_KEY")] },
    { id: "slack", name: "Slack", mono: "Sl", hue: 300, fields: [f("Token", "SLACK_BOT_TOKEN"), f("Signing secret", "SLACK_SIGNING_SECRET", true, { optional: true })], alt: ["SLACK_TOKEN", "SLACK_APP_TOKEN"] },
    { id: "discord", name: "Discord", mono: "Dc", hue: 235, fields: [f("Bot token", "DISCORD_TOKEN"), f("Application ID", "DISCORD_APPLICATION_ID", false, { optional: true })], alt: ["DISCORD_BOT_TOKEN"] },
    { id: "huggingface", name: "Hugging Face", mono: "HF", hue: 45, fields: [f("Token", "HF_TOKEN")], alt: ["HUGGINGFACE_TOKEN", "HUGGING_FACE_HUB_TOKEN"] },
    { id: "vercel", name: "Vercel", mono: "Ve", hue: 0, sat: 0, fields: [f("Token", "VERCEL_TOKEN")] },
    { id: "netlify", name: "Netlify", mono: "Nf", hue: 176, fields: [f("Token", "NETLIFY_AUTH_TOKEN")] },
    { id: "digitalocean", name: "DigitalOcean", mono: "DO", hue: 212, fields: [f("Token", "DIGITALOCEAN_TOKEN")], alt: ["DIGITALOCEAN_ACCESS_TOKEN", "DO_TOKEN"] },
    { id: "supabase", name: "Supabase", mono: "Sb", hue: 150, fields: [f("Project URL", "SUPABASE_URL", false), f("Anon key", "SUPABASE_ANON_KEY", false), f("Service role key", "SUPABASE_SERVICE_ROLE_KEY")], alt: ["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "SUPABASE_ACCESS_TOKEN"] },
    { id: "firebase", name: "Firebase", mono: "Fb", hue: 40, fields: [f("API key", "FIREBASE_API_KEY"), f("Project ID", "FIREBASE_PROJECT_ID", false, { optional: true })] },
    { id: "mongodb", name: "MongoDB Atlas", mono: "Mo", hue: 120, fields: [f("Connection string", "MONGODB_URI")], alt: ["MONGO_URL", "MONGODB_URL", "MONGO_URI"] },
    { id: "database", name: "Database URL", mono: "DB", hue: 190, fields: [f("Connection URL", "DATABASE_URL")], alt: ["POSTGRES_URL", "MYSQL_URL", "REDIS_URL", "PG_URL"] },
    { id: "generic", name: "API key", mono: "K", hue: 210, sat: 8, fields: [f("Key", "API_KEY")] },
    { id: "login", name: "Username and password", mono: "Pw", hue: 270, sat: 8, fields: [f("Username", "USERNAME", false), f("Password", "PASSWORD"), f("URL", "", false, { optional: true })] },
    { id: "custom", name: "Several values", mono: "+", hue: 30, sat: 8, fields: [f("Value 1", ""), f("Value 2", "")] }
  ];
  var byId = {};
  providers.forEach(function (p) { byId[p.id] = p; });

  function provider(id) { return byId[id] || null; }

  // Rules are tried in order; the first match wins. field is the index of
  // the preset field the value belongs in.
  var rules = [
    { re: /^-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/, ssh: true },
    { re: /^sk-ant-(api|admin)\d*-[\w-]{20,}$/, p: "anthropic", field: 0 },
    { re: /^sk-ant-[\w-]{20,}$/, p: "anthropic", field: 0 },
    { re: /^sk-(proj|svcacct|admin)-[\w-]{20,}$/, p: "openai", field: 0 },
    { re: /^sk-[A-Za-z0-9]{20,}$/, p: "openai", field: 0, guess: true },
    { re: /^org-[A-Za-z0-9]{20,}$/, p: "openai", field: 1 },
    { re: /^(sk|rk)_(live|test)_[A-Za-z0-9]{10,}$/, p: "stripe", field: 1, mode: 2 },
    { re: /^pk_(live|test)_[A-Za-z0-9]{10,}$/, p: "stripe", field: 0, mode: 1 },
    { re: /^whsec_[A-Za-z0-9]{20,}$/, p: "stripe", field: 2 },
    { re: /^AKIA[0-9A-Z]{16}$/, p: "aws", field: 0 },
    { re: /^ASIA[0-9A-Z]{16}$/, p: "aws", field: 0, note: "A temporary key: it also needs its session token." },
    { re: /^github_pat_[A-Za-z0-9_]{40,}$/, p: "github", field: 0, note: "A fine-grained personal access token." },
    { re: /^gh[pousr]_[A-Za-z0-9]{30,}$/, p: "github", field: 0 },
    { re: /^(glpat|gloas|gldt|glrt|glptt)-[\w-]{20,}$/, p: "gitlab", field: 0 },
    { re: /^xox[baprse]-[\w-]{10,}$/, p: "slack", field: 0 },
    { re: /^xapp-[\w-]{10,}$/, p: "slack", field: 0, env: "SLACK_APP_TOKEN" },
    { re: /^SG\.[\w-]{16,}\.[\w-]{20,}$/, p: "sendgrid", field: 0 },
    { re: /^hf_[A-Za-z0-9]{30,}$/, p: "huggingface", field: 0 },
    { re: /^do[opr]_v1_[a-f0-9]{40,}$/, p: "digitalocean", field: 0 },
    { re: /^nfp_[A-Za-z0-9]{30,}$/, p: "netlify", field: 0 },
    { re: /^sbp_[a-f0-9]{30,}$/, p: "supabase", field: 2, env: "SUPABASE_ACCESS_TOKEN", note: "A Supabase personal access token." },
    { re: /^sb_secret_[\w-]{10,}$/, p: "supabase", field: 2 },
    { re: /^sb_publishable_[\w-]{10,}$/, p: "supabase", field: 1 },
    { re: /^https:\/\/[a-z0-9]{10,}\.supabase\.co\/?$/, p: "supabase", field: 0 },
    { re: /^AIza[\w-]{35}$/, p: "google-ai", field: 0, note: "Google API keys look the same for Gemini, Firebase and Maps." },
    { re: /^AC[0-9a-f]{32}$/, p: "twilio", field: 0 },
    { re: /^SK[0-9a-f]{32}$/, p: "twilio", field: 0, note: "A Twilio API key SID; keep its secret with it." },
    { re: /^mongodb(\+srv)?:\/\/\S+$/, p: "mongodb", field: 0 },
    { re: /^postgres(ql)?:\/\/\S+$/, p: "database", field: 0, name: "Postgres database" },
    { re: /^mysql:\/\/\S+$/, p: "database", field: 0, name: "MySQL database" },
    { re: /^rediss?:\/\/\S+$/, p: "database", field: 0, name: "Redis", env: "REDIS_URL" },
    { re: /^[MNO][A-Za-z\d_-]{23,27}\.[\w-]{6}\.[\w-]{27,40}$/, p: "discord", field: 0 },
    { re: /^eyJ[\w-]+\.eyJ[\w-]+\.[\w-]+$/, jwt: true }
  ];

  // detect recognises a pasted value. It returns null when nothing matches.
  function detect(value) {
    var v = String(value || "").trim();
    if (!v) return null;
    if (v.charAt(0) === "{") {
      try {
        var j = JSON.parse(v);
        if (j && j.type === "service_account") {
          return { provider: "gcp-sa", field: 0, env: "GOOGLE_CREDENTIALS", mode: "", name: j.project_id ? "Service account · " + j.project_id : "", note: j.client_email ? "Service account " + j.client_email + "." : "" };
        }
      } catch (e) { /* not JSON */ }
      return null;
    }
    for (var i = 0; i < rules.length; i++) {
      var r = rules[i];
      var m = r.re.exec(v);
      if (!m) continue;
      if (r.ssh) return { ssh: true };
      if (r.jwt) return { jwt: true, note: "A JSON Web Token. Pick its provider below." };
      var p = byId[r.p];
      return {
        provider: r.p,
        field: r.field,
        env: r.env || p.fields[r.field].env,
        mode: r.mode ? m[r.mode] : "",
        name: r.name || "",
        guess: !!r.guess,
        note: r.note || ""
      };
    }
    return null;
  }

  // ---- .env files ----------------------------------------------------------

  // parseDotenv reads KEY=value lines the way the common dotenv loaders do:
  // optional "export", # comments, single, double and back quotes (double
  // quotes understand \n, \", \\ and \$), and quoted values over several
  // lines.
  function parseDotenv(text) {
    var src = String(text || "").replace(/\r\n?/g, "\n");
    if (src.charCodeAt(0) === 0xfeff) src = src.slice(1);
    var out = [], skipped = [];
    var lines = src.split("\n");
    for (var i = 0; i < lines.length; i++) {
      var first = i + 1;
      var line = lines[i].trim();
      if (!line || line.charAt(0) === "#") continue;
      var m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_.\-]*)\s*=\s*(.*)$/.exec(line);
      if (!m) { skipped.push(i + 1); continue; }
      var key = m[1], rest = m[2], value;
      var q = rest.charAt(0);
      if (q === '"' || q === "'" || q === "`") {
        var body = rest.slice(1), end = closing(body, q);
        while (end < 0 && i + 1 < lines.length) {
          i++;
          body += "\n" + lines[i];
          end = closing(body, q);
        }
        if (end < 0) { skipped.push(first); continue; }
        value = body.slice(0, end);
        if (q === '"') value = value.replace(/\\([nrt"\\$])/g, function (_, c) { return { n: "\n", r: "\r", t: "\t" }[c] || c; });
      } else {
        value = rest.replace(/\s+#.*$/, "").trim();
      }
      out.push({ key: key, value: value, line: first });
    }
    return { entries: out, skipped: skipped };
  }
  function closing(s, q) {
    for (var k = 0; k < s.length; k++) {
      if (q === '"' && s.charAt(k) === "\\") { k++; continue; }
      if (s.charAt(k) === q) return k;
    }
    return -1;
  }

  var secretWords = /(KEY|SECRET|TOKEN|PASSWORD|PASSWD|PASS|PWD|AUTH|CREDENTIAL|PRIVATE|DSN|SALT|SIGNING|_URL$|_URI$|CONNECTION)/;

  // envOwner finds the preset and field an environment variable name
  // belongs to.
  var envIndex = null;
  function envOwner(name) {
    if (!envIndex) {
      envIndex = {};
      providers.forEach(function (p) {
        if (p.id === "generic" || p.id === "login" || p.id === "custom") return;
        p.fields.forEach(function (fl, k) { if (fl.env) envIndex[fl.env] = { p: p.id, field: k }; });
      });
      providers.forEach(function (p) {
        (p.alt || []).forEach(function (a) {
          if (envIndex[a]) return;
          var k = 0;
          if (p.id === "supabase") k = /URL/.test(a) ? 0 : /ANON/.test(a) ? 1 : 2;
          if (p.id === "stripe") k = 0;
          if (p.id === "aws") k = 3;
          envIndex[a] = { p: p.id, field: k };
        });
      });
    }
    return envIndex[name] || null;
  }

  // groupDotenv turns parsed entries into items: variables of one
  // multi-value preset (AWS, Stripe, Twilio...) become one item, the rest one
  // item each.
  function groupDotenv(entries) {
    var groups = {}, order = [], items = [];
    entries.forEach(function (e) {
      var own = envOwner(e.key);
      var p = own && byId[own.p];
      if (p && p.fields.length > 1) {
        if (!groups[p.id]) { groups[p.id] = { provider: p.id, name: p.name, fields: [] }; order.push({ g: p.id }); }
        var fl = p.fields[own.field];
        groups[p.id].fields.push({ label: fl.label, value: e.value, envVar: e.key, secret: fl.secret, pos: own.field });
        return;
      }
      order.push({ e: e, own: own });
    });
    order.forEach(function (o) {
      if (o.g) {
        var g = groups[o.g];
        g.fields.sort(function (a, b) { return a.pos - b.pos; });
        g.fields.forEach(function (x) { delete x.pos; });
        items.push(g);
        return;
      }
      var e = o.e, prov = o.own ? o.own.p : "", secret = true;
      var d = detect(e.value);
      if (!prov && d && d.provider) prov = d.provider;
      if (prov && byId[prov]) {
        var fl = byId[prov].fields[o.own ? o.own.field : d.field];
        secret = fl ? fl.secret : true;
      } else {
        secret = secretWords.test(e.key.toUpperCase());
      }
      items.push({
        provider: prov || "generic",
        name: prov ? byId[prov].name : e.key,
        mode: d && d.mode ? d.mode : "",
        fields: [{ label: prov ? (byId[prov].fields[o.own ? o.own.field : d.field] || {}).label || "Value" : "Value", value: e.value, envVar: e.key, secret: secret }]
      });
    });
    return items;
  }

  // envName turns a label into a variable name: "My key" -> "MY_KEY".
  function envName(s) {
    var n = String(s || "").toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "");
    if (!n) return "SECRET";
    return /^[0-9]/.test(n) ? "_" + n : n;
  }

  // daysUntil counts whole days from today (local) to a YYYY-MM-DD date.
  function daysUntil(date, today) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date || "");
    if (!m) return null;
    var t = today || new Date();
    var a = Date.UTC(t.getFullYear(), t.getMonth(), t.getDate());
    var b = Date.UTC(+m[1], +m[2] - 1, +m[3]);
    return Math.round((b - a) / 86400000);
  }

  var api = { providers: providers, provider: provider, detect: detect, parseDotenv: parseDotenv, groupDotenv: groupDotenv, envName: envName, daysUntil: daysUntil };
  root.KV = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
