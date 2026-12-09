// Server connections: the vault (create, unlock, lock), the connection form
// with its test and SSH host-key trust, and delete. Secrets go out once, on
// save, and are never shown again: a stored password is only ever "kept".
import { api } from "./api.js";
import { h, clear, button, dialog, confirmBox, say } from "./dom.js";

const PORTS = { postgres: 5432, mysql: 3306 };
const TLS_CHOICES = [
  ["verify-full", "Verify the certificate and the host name (recommended)"],
  ["verify-ca", "Verify the certificate only, not the host name"],
  ["require", "Encrypt without checking the certificate (less safe)"],
  ["off", "No encryption (less safe)"],
];

export async function vaultStatus() {
  return api("GET", "api/vault");
}

// ensureVault resolves true once the vault is open. It asks for the
// passphrase, or offers to create the vault the first time.
export async function ensureVault() {
  const st = await vaultStatus();
  if (st.unlocked) return true;
  return unlockDialog(st.exists);
}

export function unlockDialog(exists) {
  return new Promise((resolve) => {
    const pass = h("input", { type: "password", "aria-label": "Passphrase", autocomplete: exists ? "current-password" : "new-password", spellcheck: false });
    const again = h("input", { type: "password", "aria-label": "Passphrase again", autocomplete: "new-password", spellcheck: false });
    const err = h("p", { class: "err", role: "alert", hidden: true });
    const showErr = (m) => {
      err.textContent = m;
      err.hidden = false;
      return false;
    };
    let done = false;
    const finish = (v) => {
      if (!done) {
        done = true;
        resolve(v);
      }
    };
    dialog({
      title: exists ? "Unlock the vault" : "Create the vault",
      onClose: () => finish(false),
      body: [
        h("p", { class: "small muted" }, exists ? "Server passwords and SSH keys are kept in an encrypted vault. Enter its passphrase to use them." : "Server passwords and SSH keys are kept in an encrypted vault on this device. The passphrase is not stored, so if it is lost the vault cannot be opened. Use at least 8 characters."),
        h("label", null, "Passphrase"),
        pass,
        exists ? null : h("label", null, "Passphrase again"),
        exists ? null : again,
        err,
      ],
      actions: [
        { label: "Cancel", kind: "quiet" },
        {
          label: exists ? "Unlock" : "Create vault",
          run: async () => {
            if (!exists && pass.value !== again.value) return showErr("The two passphrases are not the same.");
            try {
              await api("POST", exists ? "api/vault/unlock" : "api/vault/create", { passphrase: pass.value });
              finish(true);
              return true;
            } catch (e) {
              if (e.status === 403) return showErr("That passphrase does not open the vault.");
              if (e.status === 429) return showErr("Wait a moment and try again.");
              return showErr(e.message);
            }
          },
        },
      ],
    });
    pass.focus();
  });
}

export async function lockVault() {
  await api("POST", "api/vault/lock", {});
}

// payload is the form as the server takes it. A null secret keeps what is
// stored; an empty string clears it.
function payloadOf(f, editing) {
  const ssh = f.ssh.checked
    ? {
        host: f.sshHost.value.trim(),
        port: Number(f.sshPort.value) || 22,
        user: f.sshUser.value.trim(),
        key: f.sshKey.value.trim() === "" ? null : f.sshKey.value.trim(),
        password: f.sshPassword.value === "" ? null : f.sshPassword.value,
        hostKey: f.trusted ?? null,
      }
    : null;
  return {
    name: f.name.value.trim(),
    engine: f.engine.value,
    host: f.host.value.trim(),
    port: Number(f.port.value) || 0,
    database: f.database.value.trim(),
    user: f.user.value.trim(),
    tls: f.tls.value,
    production: f.production.checked,
    password: editing && f.password.value === "" ? null : f.password.value,
    ca: f.clearCA.checked ? "" : f.ca.value.trim() === "" ? null : f.ca.value,
    ssh,
  };
}

// connectionDialog creates a connection, or edits one (existing is its view
// from the server). onDone runs after a save.
export function connectionDialog(existing, onDone) {
  const editing = !!existing;
  const ex = existing || { engine: "postgres", tls: "verify-full", production: false };
  const f = {
    name: h("input", { value: ex.name || "", "aria-label": "Name", spellcheck: false }),
    engine: h("select", { "aria-label": "Engine" }, h("option", { value: "postgres" }, "PostgreSQL"), h("option", { value: "mysql" }, "MySQL or MariaDB")),
    host: h("input", { value: ex.host || "", "aria-label": "Host", placeholder: "db.example.net or 192.168.1.20", spellcheck: false }),
    port: h("input", { type: "number", min: 1, max: 65535, value: ex.port || "", "aria-label": "Port", placeholder: "5432" }),
    database: h("input", { value: ex.database || "", "aria-label": "Database", spellcheck: false }),
    user: h("input", { value: ex.user || "", "aria-label": "User", spellcheck: false, autocomplete: "off" }),
    password: h("input", { type: "password", "aria-label": "Password", autocomplete: "new-password", placeholder: editing && ex.hasPassword ? "A password is stored. Type a new one to change it." : "" }),
    tls: h("select", { "aria-label": "Encryption" }, TLS_CHOICES.map(([v, label]) => h("option", { value: v }, label))),
    ca: h("textarea", { "aria-label": "Certificate authority (PEM)", rows: 3, spellcheck: "false", placeholder: editing && ex.hasCA ? "A certificate is stored. Paste a new one to replace it." : "Paste the PEM certificate, if the server uses a private authority" }),
    clearCA: h("input", { type: "checkbox", "aria-label": "Remove the stored certificate" }),
    production: h("input", { type: "checkbox", "aria-label": "Production" }),
    ssh: h("input", { type: "checkbox", "aria-label": "Use an SSH tunnel" }),
    sshHost: h("input", { value: ex.ssh?.host || "", "aria-label": "SSH host", spellcheck: false }),
    sshPort: h("input", { type: "number", min: 1, max: 65535, value: ex.ssh?.port || "", "aria-label": "SSH port", placeholder: "22" }),
    sshUser: h("input", { value: ex.ssh?.user || "", "aria-label": "SSH user", spellcheck: false, autocomplete: "off" }),
    sshKey: h("textarea", { "aria-label": "SSH private key", rows: 3, spellcheck: "false", placeholder: editing && ex.ssh?.hasKey ? "A key is stored. Paste a new one to replace it." : "Paste an OpenSSH or PEM private key without a passphrase" }),
    sshPassword: h("input", { type: "password", "aria-label": "SSH password", autocomplete: "new-password", placeholder: editing && ex.ssh?.hasPassword ? "A password is stored. Type a new one to change it." : "" }),
  };
  f.engine.value = ex.engine || "postgres";
  f.tls.value = ex.tls || "verify-full";
  f.production.checked = !!ex.production;
  f.ssh.checked = !!ex.ssh;
  f.trusted = undefined; // the host key the person has trusted in this form
  const pinned = ex.ssh?.hostKey || "";
  const keyLine = h("p", { class: "small" });
  const result = h("p", { role: "status", hidden: true });
  const err = h("p", { class: "err", role: "alert", hidden: true });
  const sshBox = h("div", { class: "sshbox" });
  const portHint = () => {
    if (!f.port.value) f.port.placeholder = String(PORTS[f.engine.value]);
  };
  f.engine.addEventListener("change", portHint);
  portHint();

  const drawKey = () => {
    const fp = f.trusted !== undefined ? f.trusted : pinned;
    keyLine.textContent = !f.ssh.checked ? "" : fp ? "Host key trusted: " + fp : "The SSH host key is not trusted yet. Test the connection to see it.";
  };
  const sshFields = () => {
    clear(sshBox, f.ssh.checked ? [h("label", null, "SSH host"), f.sshHost, h("label", null, "SSH port"), f.sshPort, h("label", null, "SSH user"), f.sshUser, h("label", null, "SSH private key"), f.sshKey, h("label", null, "SSH password"), f.sshPassword] : null, f.ssh.checked ? keyLine : null);
    drawKey();
  };
  f.ssh.addEventListener("change", sshFields);
  sshFields();

  const showResult = (ok, text, tone) => {
    result.className = tone;
    result.textContent = text;
    result.hidden = false;
  };
  const test = async () => {
    result.hidden = true;
    err.hidden = true;
    const body = { ...payloadOf(f, editing), id: editing ? existing.id : "" };
    try {
      const out = await api("POST", "api/connections/test", body);
      if (out.ok) {
        drawKey();
        showResult(true, out.message, "ok");
        return true;
      }
      showResult(false, "Could not connect at the " + out.step + " step. " + out.message, "err");
      if (out.hostKey) {
        const trust = button("Trust this host key", {
          class: "quiet",
          onclick: async () => {
            f.trusted = out.hostKey;
            drawKey();
            trust.remove();
            await test();
          },
        });
        result.append(" ", trust);
        result.append(h("span", { class: "small muted" }, out.hostKeyChanged ? " The key changed since it was trusted. Check it with the host's owner before trusting." : " Check the fingerprint with the host's owner before trusting it."));
      }
      return false;
    } catch (e) {
      showResult(false, e.message, "err");
      return false;
    }
  };

  const save = async () => {
    err.hidden = true;
    const body = payloadOf(f, editing);
    try {
      if (editing) await api("PUT", "api/connections/" + existing.id, body);
      else await api("POST", "api/connections", body);
      onDone?.();
      return true;
    } catch (e) {
      err.textContent = e.message;
      err.hidden = false;
      return false;
    }
  };

  const remove = editing
    ? async () => {
        if (!(await confirmBox({ title: "Delete this connection?", text: existing.name + " is removed from the vault and the library. The server itself is not changed.", ok: "Delete", danger: true }))) return;
        try {
          await api("DELETE", "api/connections/" + existing.id);
          onDone?.();
        } catch (e) {
          say(e.message, "err");
        }
      }
    : null;

  const body = h(
    "div",
    null,
    h("label", null, "Name"),
    f.name,
    h("label", null, "Engine"),
    f.engine,
    h("label", null, "Host"),
    f.host,
    h("div", { class: "row2" }, h("div", null, h("label", null, "Port"), f.port), h("div", { class: "grow" }, h("label", null, "Database"), f.database)),
    h("label", null, "User"),
    f.user,
    h("label", null, "Password"),
    f.password,
    h("label", null, "Encryption"),
    f.tls,
    h("label", null, "Certificate authority"),
    f.ca,
    editing && ex.hasCA ? h("label", { class: "check" }, f.clearCA, " Remove the stored certificate") : null,
    h("label", { class: "check" }, f.production, " Production database"),
    h("label", { class: "check" }, f.ssh, " Connect through an SSH tunnel"),
    sshBox,
    result,
    err,
  );
  // A weaker encryption choice is named on the connection: the page warns.
  const weak = h("p", { class: "small warn", hidden: true }, "This connection is not fully checked. Anyone on the network path could read or change the data.");
  const syncWeak = () => (weak.hidden = !(f.tls.value === "require" || f.tls.value === "off"));
  f.tls.addEventListener("change", syncWeak);
  syncWeak();
  body.insertBefore(weak, f.tls.nextSibling);

  dialog({
    title: editing ? "Connection settings" : "New connection",
    width: 520,
    body,
    actions: [
      ...(remove ? [{ label: "Delete", kind: "danger", run: async () => (await remove(), true) }] : []),
      { label: "Test connection", kind: "quiet", run: async () => (await test(), false) },
      { label: "Cancel", kind: "quiet" },
      { label: "Save", run: save },
    ],
  });
}
