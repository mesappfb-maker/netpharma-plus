const $ = (id) => document.getElementById(id);

let accessToken = null;
let refreshToken = null;
const serverBase = () => $("server").value.trim().replace(/\/+$/, "");

function show(el, ok, text) {
  el.className = "msg " + (ok ? "ok" : "err");
  el.textContent = text;
}

async function api(path, options = {}) {
  const headers = { "Content-Type": "application/json", ...(options.headers || {}) };
  if (accessToken) headers["Authorization"] = "Bearer " + accessToken;
  const response = await fetch(serverBase() + path, { ...options, headers });
  if (response.status === 401 && refreshToken) {
    const renewed = await fetch(serverBase() + "/api/v1/auth/refresh/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refresh: refreshToken }),
    });
    if (renewed.ok) {
      const data = await renewed.json();
      accessToken = data.access;
      headers["Authorization"] = "Bearer " + accessToken;
      return fetch(serverBase() + path, { ...options, headers });
    }
    refreshToken = null;
  }
  return response;
}

async function login() {
  const btn = $("loginBtn");
  btn.disabled = true;
  show($("loginMsg"), true, "Connexion…");
  try {
    const response = await fetch(serverBase() + "/api/v1/auth/login/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: $("email").value.trim(), password: $("password").value }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data?.error?.message || "Connexion refusée.");
    accessToken = data.access;
    refreshToken = data.refresh;
    localStorage.setItem("mcg.server", serverBase());
    localStorage.setItem("mcg.email", $("email").value.trim());
    show($("loginMsg"), true, "Connecté en tant que " + data.user.full_name + ".");
    $("genCard").classList.remove("hidden");
    $("listCard").classList.remove("hidden");
    await loadCompanies();
    await loadLicenses();
  } catch (error) {
    show($("loginMsg"), false, error.message);
  } finally {
    btn.disabled = false;
  }
}

async function loadCompanies() {
  const response = await api("/api/v1/licensing/admin/companies/");
  if (!response.ok) throw new Error("Liste des sociétés indisponible.");
  const data = await response.json();
  $("company").innerHTML = data.results
    .map((c) => `<option value="${c.id}">${c.name}${c.city ? " — " + c.city : ""}</option>`)
    .join("");
}

async function loadLicenses() {
  const response = await api("/api/v1/licensing/admin/licenses/");
  if (!response.ok) return;
  const data = await response.json();
  $("licenseRows").innerHTML = data.results
    .map((l) => {
      const exp = new Date(l.expires_at);
      const date = exp.toLocaleDateString("fr-FR");
      const past = exp < new Date();
      return `<tr>
        <td class="key">${l.key}</td>
        <td>${l.company_name}</td>
        <td>${l.seats_used}/${l.max_devices}</td>
        <td>${date}${past ? " (expirée)" : ""}</td>
        <td>${l.status}</td>
      </tr>`;
    })
    .join("");
}

async function generate() {
  const btn = $("genBtn");
  btn.disabled = true;
  show($("genMsg"), true, "Génération…");
  $("keyBox").style.display = "none";
  try {
    const response = await api("/api/v1/licensing/admin/licenses/", {
      method: "POST",
      body: JSON.stringify({
        company: Number($("company").value),
        months: Number($("months").value),
        max_devices: Number($("devices").value),
        label: $("label").value.trim(),
        notes: $("notes").value.trim(),
      }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data?.error?.message || "Création refusée.");
    const exp = new Date(data.expires_at).toLocaleDateString("fr-FR");
    $("keyValue").textContent = data.key;
    $("keyMeta").textContent = `${data.company_name} · ${data.max_devices} poste(s) · valable jusqu'au ${exp}`;
    $("keyBox").style.display = "block";
    show($("genMsg"), true, "Licence créée — communiquez cette clé au client.");
    await loadLicenses();
  } catch (error) {
    show($("genMsg"), false, error.message);
  } finally {
    btn.disabled = false;
  }
}

$("loginBtn").addEventListener("click", login);
$("genBtn").addEventListener("click", generate);
$("copyBtn").addEventListener("click", async () => {
  await navigator.clipboard.writeText($("keyValue").textContent);
  $("copyBtn").textContent = "Copiée !";
  setTimeout(() => ($("copyBtn").textContent = "Copier la clé"), 1500);
});
$("password").addEventListener("keydown", (e) => e.key === "Enter" && login());

$("server").value = localStorage.getItem("mcg.server") || "http://127.0.0.1:8000";
$("email").value = localStorage.getItem("mcg.email") || "";
