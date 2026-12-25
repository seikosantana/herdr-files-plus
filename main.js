// A lazy file browser for the focused pane's folder, with bounded read-only previews.
import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, InputState, Input } from "gpui-base";
import { spaces, panes, focused, exec, hc, readTextFile, watchFolder, theme, settings, window, props, appHome, notify, openOverlay, closeOverlay, shared, setShared } from "herdr";

const IMAGES = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg", "ico"]);
const isWin = () => window()?.platform === "windows";
const script = name => `${appHome()}/mods/files-plus/${name}`;
const PS = ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File"];

// A remote space's ssh target (from `hc machine ls`), for scp. Null on this computer.
async function sshTarget(on) {
  if (!on) return null;
  const r = await hc(["machine", "ls", "--json"]);
  const m = JSON.parse(r.stdout).machines.find(x => x.name === on);
  if (!m) throw new Error(`Unknown machine ${on}`);
  if (m.via) throw new Error(`${on} is not reached over plain ssh; scp is not available`);
  if (m.state !== "connected") throw new Error(`${on} is ${m.state}`);
  return m.target;
}

// The panels share data in one VM, but their host tasks belong to separate copies.
const scans = globalThis[Symbol.for("herdr.repoStatus.v2")] ??= new Map();

async function repoStatus(root, on, { after, visiting, urgent, allowInactive }, cx, current) {
  const repo = JSON.stringify([on, root]), now = Date.now();
  for (const [key, scan] of scans) {
    if (scan.pollAt <= now || (!scan.pollAt && scan.task.is_done())) scans.delete(key);
  }
  while (current()) {
    let scan = scans.get(repo);
    const pending = scan && !scan.pollAt && !scan.task.is_done();
    const reusable = scan?.status?.code === 0 && Date.now() < scan.pollAt
      && (scan.started >= after || (!urgent && Date.now() < scan.watchAt));
    if (!reusable && (!pending || (visiting && scan.started !== undefined && scan.started < after))) {
      if (!allowInactive && window()?.active === false) return null;
      const next = {};
      next.task = cx.spawn(async cx => {
        await cx.sleep(25); // Let both listeners for a watch batch join before starting Git.
        if (!allowInactive && window()?.active === false) return;
        next.started = Date.now();
        try {
          next.status = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"], { cwd: root, on });
        } catch (error) {
          next.error = error;
        } finally {
          const finished = Date.now(), duration = finished - next.started;
          const delay = duration < 500 ? 0 : Math.min(60000, 5 * duration);
          next.watchAt = finished + delay;
          next.pollAt = finished + Math.max(10000, delay);
          if (next.status?.code !== 0 && scans.get(repo) === next) scans.delete(repo);
        }
      });
      scans.set(repo, next);
      scan = next;
    }
    // Resume through our own host task, so another copy's close cannot cancel our follow-up work.
    while (current() && !scan.pollAt && !scan.task.is_done()) await cx.sleep(50);
    if (!current()) return null;
    if (!scan.pollAt) continue; // The scanning copy closed or reloaded.
    return scan;
  }
  return null;
}

function location() {
  const space = spaces().find(s => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder, on, space: space?.id };
}
const key = () => JSON.stringify(location());
const under = (root, path) => `${root.endsWith("/") ? root : root + "/"}${path}`;
// A typed source: absolute and ~ paths stay as they are, anything else is inside the panel's folder.
const resolve = (root, path) => /^(\/|\\|~([\/\\]|$)|[A-Za-z]:)/.test(path) ? path : under(root, path.replace(/^\.[\/\\]/, ""));
const baseName = path => path.replace(/[\/\\]+$/, "").split(/[\/\\]/).pop();
// A popup or dialog loses its pending work when it closes, so it hands the job to the panel that opened it.
const JOB = "files-plus.job";
const handOff = (owner, on, root, action, ...args) => setShared(JOB, { owner, on, root, action, args });
const openSaveAs = (owner, on, root, path) => openOverlay({ mod: "files-plus", kind: "dialog", width: 520, props: { saveAs: { owner, on, root, path } } });
const LANG = { ts: "js", tsx: "js", mts: "js", cts: "js", jsx: "js", mjs: "js", toml: "yaml", jsonc: "json", svelte: "html", vue: "html" };
const PER_FOLDER = 500, TOTAL = 5000;

async function directory(path, on) {
  const windowsDirectory = async () => {
    // Windows PowerShell otherwise uses the console code page; exec decodes UTF-8.
    // Links keep directory attributes even when dangling; check their target.
    // Other reparse points (OneDrive's folders) have no LinkType and are folders.
    // PowerShell reads curly single quotes as quotes too, so they're doubled like '.
    const r = await exec("powershell", ["-NoProfile", "-Command", "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); & { param($p) @(Get-ChildItem -LiteralPath $p -Force -ErrorAction Stop | Where-Object Name -ne '.git' | Select-Object -First 501 | ForEach-Object { @{ name=$_.Name; dir=($_.PSIsContainer -and (-not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -or -not $_.LinkType -or ($_.Target -and [IO.Directory]::Exists(([IO.Path]::Combine([IO.Path]::GetDirectoryName($_.FullName), $_.Target[0])))))) } }) | ConvertTo-Json -Compress } '" + path.replace(/['‘’‚‛]/g, "$&$&") + "'"], { on });
    if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
    const result = JSON.parse(r.stdout || "[]");
    return Array.isArray(result) ? result : [result];
  };
  if (!on && window()?.platform === "windows" && !settings()?.wsl) return windowsDirectory();
  const script = 'n=0; for p in "$1"/* "$1"/.[!.]* "$1"/..?*; do [ -e "$p" ] || [ -L "$p" ] || continue; name=${p##*/}; [ "$name" = .git ] && continue; if [ -d "$p" ]; then kind=d; else kind=f; fi; printf "%s\\0%s\\0" "$kind" "$name"; n=$((n+1)); [ "$n" -gt 500 ] && break; done; test -d "$1"';
  let r;
  try { r = await exec("sh", ["-c", script, "files", path], { on }); }
  catch (e) {
    if (on && String(e).includes("cannot start sh: program not found")) return windowsDirectory();
    throw e;
  }
  if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
  const fields = r.stdout.split("\0"), out = [];
  for (let i = 0; i + 1 < fields.length; i += 2) out.push({ name: fields[i + 1], dir: fields[i] === "d" });
  return out;
}

export default class Files extends View {
  init(_props, cx) {
    if (props()?.menu) return;
    if (props()?.saveAs) return this.initSaveAs(cx);
    this.id = `${Date.now()}-${Math.random()}`;
    this.saved = new Map(); this.transfers = new Map();
    this.entries = new Map(); this.folders = new Set(); this.pending = new Set(); this.marks = {};
    this.refresh(cx);
    cx.timer.every(500, cx => { this.takeJob(cx); this.pollTransfers(cx); this.refreshIfDue(cx); });
  }

  // download.ps1 writes "copied total" (bytes) into each running download's progress file.
  pollTransfers(cx) {
    if (!this.transfers.size && !this.showedTransfers) return;
    this.showedTransfers = this.transfers.size > 0;
    cx.spawn(async cx => {
      for (const [file, transfer] of this.transfers) {
        const text = await readTextFile(file).catch(() => null);
        const [done, total] = (text ?? "").trim().split(" ").map(Number);
        if (total >= 0) Object.assign(transfer, { done, total });
      }
      cx.notify();
    });
  }

  transferBars(t) {
    const size = n => n >= 1e9 ? `${(n / 1e9).toFixed(2)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.round(n / 1e3)} kB`;
    return [...(this.transfers?.values() ?? [])].map(({ name, done, total }) => {
      const part = total ? Math.min(1, done / total) : 0;
      return v_flex().flex_none().px(14).py(8).gap(5).border_t(1).border_color(t.border).text_size(11.5)
        .child(h_flex().gap(8)
          .child(div().flex_1().min_w(0).truncate().child(name))
          .child(div().flex_none().text_color(t.dim).child(total ? `${size(done)} of ${size(total)} · ${Math.floor(part * 100)}%` : done ? size(done) : "Starting…")))
        .child(div().w_full().h(4).rounded(2).bg(t.hover).child(div().h(4).rounded(2).bg(t.accent).w(`${Math.round(part * 1000) / 10}%`)));
    });
  }

  takeJob(cx) {
    const job = shared(JOB);
    if (job?.owner !== this.id) return;
    setShared(JOB, null);
    const { on, root, action, args } = job;
    // The space may have changed since the menu or dialog opened.
    const view = on === this.on && root === this.root ? this : Object.assign(Object.create(Files.prototype), { on, root, context: null, transfers: this.transfers });
    cx.spawn(async cx => {
      if (action === "upload") await view.upload(args[0], cx);
      else await view[action](...args);
    });
  }

  refreshIfDue(cx) {
    const active = window()?.active !== false, context = this.context;
    const refocused = active && this.windowActive === false;
    this.windowActive = active;
    if (!context) return;
    if (refocused && (context.dirtyAt || !context.watch)) context.catchUp = true;
    if (!active || this.loading) return;
    const now = Date.now();
    if (context.catchUp || (context.dirtyAt && now >= context.watchAt) || now >= context.pollAt) this.refresh(cx);
  }

  watch(root, context, cx) {
    if (context.on || context.watch?.root === root) return;
    context.watch?.pending?.cancel();
    const watch = { root };
    context.watch = watch;
    cx.spawn(async cx => {
      try {
        while (this.context === context && context.watch === watch) {
          watch.pending = watchFolder(root);
          const paths = await watch.pending;
          if (paths.length && context.watch === watch && this.current(context)) {
            context.dirtyAt = Date.now() + 1;
            this.refreshIfDue(cx);
          }
        }
      } catch {
        if (context.watch === watch) context.watch = null;
      }
    });
  }

  current(context) {
    return this.context === context && key() === context.key;
  }

  async loadFolder(path, context) {
    const { on, cwd: root } = context;
    const entries = await directory(path ? under(root, path) : root, on);
    if (!this.current(context) || (path && !this.folders.has(path))) return;
    const used = [...this.entries.entries()].filter(([p]) => p !== path).reduce((n, [, e]) => n + e.length, 0);
    this.entries.set(path, entries.slice(0, Math.max(0, Math.min(PER_FOLDER, TOTAL - used))).sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name)));
    if (entries.length > PER_FOLDER || used + entries.length > TOTAL) this.limited = true;
  }

  refresh(cx) {
    const { cwd, on } = location(), next = key();
    const visiting = next !== this.context?.key;
    if (visiting) {
      if (this.context) {
        this.saved.set(this.context.key, { folders: this.folders, file: this.file });
        this.context.watch?.pending?.cancel();
      }
      const saved = this.saved.get(next);
      this.context = { key: next, cwd, on, dirtyAt: 0 }; this.root = cwd; this.on = on; this.entries = new Map(); this.folders = new Set(saved?.folders);
      this.pending = new Set(); this.marks = {}; this.show(null); this.error = null; this.limited = false;
      this.loading = false;
      if (saved?.file) this.show(saved.file, cx);
    }
    const context = this.context;
    const now = Date.now();
    if (!cwd) {
      context.catchUp = false;
      context.dirtyAt = 0;
      context.pollAt = now + 10000;
      return;
    }
    if (this.loading) return;
    if (context.catchUp && !context.dirtyAt) context.dirtyAt = now + 1;
    const request = {
      after: visiting ? now + 1 : context.dirtyAt || (context.lastStatus ?? -1) + 1,
      visiting,
      urgent: visiting || context.catchUp,
      allowInactive: visiting,
    };
    context.catchUp = false;
    context.pollAt = context.watchAt = now + 10000;
    this.loading = true;
    this.limited = false;
    cx.spawn(async cx => {
      try {
        this.watch(cwd, context, cx);
        const dirtyAtListing = context.dirtyAt;
        for (const path of ["", ...this.folders]) {
          if (!this.current(context)) return;
          await this.loadFolder(path, context);
        }
        const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on }).catch(() => null);
        if (!this.current(context)) return;
        const marks = {};
        let covered = dirtyAtListing;
        if (top?.code === 0) {
          const root = top.stdout.trim();
          const scan = await repoStatus(root, on, request, cx, () => this.context === context);
          if (!scan || !this.current(context)) return;
          const { status, started, pollAt, watchAt } = scan;
          context.lastStatus = started;
          context.pollAt = pollAt;
          context.watchAt = watchAt;
          covered = Math.min(dirtyAtListing, started);
          if (request.urgent && request.after > started) context.catchUp = true;
          if (status?.code === 0) for (const entry of status.stdout.split("\0").filter(Boolean).slice(0, TOTAL)) {
            const xy = entry.slice(0, 2);
            marks[under(root, entry.slice(3))] = xy === "??" || xy.includes("A") ? "A" : xy.includes("U") ? "U" : xy.includes("D") ? "D" : "M";
          }
        } else {
          context.watchAt = Date.now();
        }
        if (!this.current(context)) return;
        if (context.dirtyAt <= covered) context.dirtyAt = 0;
        this.marks = marks; this.error = null;
      } catch (e) { if (this.current(context)) this.error = String(e); }
      finally {
        if (this.context === context) this.loading = false;
        cx.notify();
      }
    });
  }

  toggle(path, cx) {
    if (this.folders.has(path)) {
      for (const folder of [...this.folders]) if (folder === path || folder.startsWith(path + "/")) {
        this.folders.delete(folder);
        this.entries.delete(folder);
      }
    } else {
      this.folders.add(path);
      if (!this.entries.has(path) && !this.pending.has(path)) {
        const context = this.context;
        this.pending.add(path);
        cx.spawn(async cx => {
          try { await this.loadFolder(path, context); }
          catch (e) { if (this.current(context)) this.error = String(e); }
          finally { if (this.context === context) this.pending.delete(path); cx.notify(); }
        });
      }
    }
    cx.notify();
  }

  show(path, cx) {
    this.code?.release(); this.code = null; this.image = null; this.imageLoading = false; this.file = path; this.fileError = null;
    if (!path || !cx) return;
    const context = this.context, root = this.root, on = this.on;
    const ext0 = path.includes(".") ? path.split(".").pop().toLowerCase() : "";
    if (IMAGES.has(ext0)) {
      this.imageLoading = true;
      cx.spawn(async cx => {
        try {
          if (!isWin()) throw new Error("Image preview needs Windows");
          const target = await sshTarget(on);
          // image() reads from the app folder, so stage a copy there (scp for a remote file).
          this.stageN = (this.stageN ?? 0) + 1;
          const rel = `data/files-plus/preview-${this.stageN}.${ext0}`;
          const r = await exec("powershell", [...PS, script("stage.ps1"), under(root, path), `${appHome()}/${rel}`, ...(target ? [target] : [])], { timeout: 120000 });
          if (r.code !== 0) throw new Error(r.stderr.trim() || "copy failed");
          if (this.file === path && this.current(context)) this.image = rel;
        } catch (e) { if (this.file === path) this.fileError = String(e.message ?? e); }
        finally { if (this.file === path) this.imageLoading = false; cx.notify(); }
      });
      return;
    }
    cx.spawn(async cx => {
      try {
        const text = await readTextFile(under(root, path), { on });
        if (this.file !== path || !this.current(context)) return;
        if (text === null) { this.fileError = "This file is no longer available"; return; }
        if (text.includes("\0")) { this.fileError = "Binary file · no text preview"; return; }
        const t = theme(), ext = path.includes(".") ? path.split(".").pop() : "txt";
        this.code = EditorState.new({ language: LANG[ext] ?? ext, readonly: true,
          value: text.length > 400000 ? text.slice(0, 400000) + "\n… (file truncated)" : text,
          syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6 } });
      } catch { if (this.file === path && this.current(context)) this.fileError = "Cannot preview this file (binary, too large, or unreadable)"; }
      finally { cx.notify(); }
    });
  }

  // `dest` is where to save on this computer; without it, Downloads under the source's name.
  async download(path, dest) {
    if (!isWin()) { notify({ title: "Download", body: "Downloads are supported on Windows only", level: "warning" }); return; }
    const name = baseName(path);
    const progress = `${appHome()}/data/files-plus/progress-${Date.now()}-${Math.random().toString(36).slice(2)}.txt`;
    this.transfers?.set(progress, { name, done: 0, total: 0 });
    try {
      const target = await sshTarget(this.on);
      const r = await exec("powershell", [...PS, script("download.ps1"), resolve(this.root, path), "-Progress", progress, ...(target ? ["-Target", target] : []), ...(dest ? ["-Dest", dest] : [])], { timeout: 3600000 });
      if (r.code !== 0) throw new Error(r.stderr.trim() || "copy failed");
      notify({ title: "Downloaded " + name, body: r.stdout.trim(), level: "success", timeout: 4000 });
    } catch (e) { notify({ title: "Download failed", body: String(e.message ?? e), level: "error" }); }
    finally { this.transfers?.delete(progress); }
  }

  // The Save as dialog: this same mod opened with props { saveAs }.
  initSaveAs(cx) {
    const { path } = props().saveAs;
    this.from = InputState.new({ placeholder: "Absolute path, or relative to the panel's folder", value: path });
    this.to = InputState.new({ placeholder: "Downloads", value: path ? baseName(path) : "" });
    for (const field of [this.from, this.to]) field.on("submit", () => this.submitSaveAs());
    const first = path ? this.to : this.from;
    if (path) this.to.set_selected_range({ start: 0, end: baseName(path).length });
    first.focus();
    cx.timer.after(600, () => first.focus());
  }

  submitSaveAs() {
    const { saveAs: { owner, on, root }, overlay } = props();
    const from = this.from.value().trim(), to = this.to.value().trim();
    if (!from) { this.from.focus(); return; }
    handOff(owner, on, root, "download", from, to);
    closeOverlay(overlay);
  }

  saveAsDialog(t) {
    const { on, root } = props().saveAs;
    const label = text => div().pt(14).pb(6).text_size(11.5).text_color(t.dim).child(text);
    const field = state => Input.new(state).h(36).px(10).rounded(9).border_1().border_color(t.input).bg(t.background).text_size(12.8).text_color(t.foreground);
    const button = (id, text, primary, action) => h_flex().id(id).h(32).px(14).items_center().rounded(8)
      .border_1().border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.raised)
      .text_color(primary ? t.solid_foreground : t.foreground).text_size(12.5).cursor_pointer()
      .hover(s => s.opacity(0.88)).on_click(action).child(text);
    return v_flex().id("files-save-as").w_full().min_h(0).p(18).bg(t.popover).text_color(t.foreground)
      .child(div().text_size(15).font_semibold().child("Save as"))
      .child(label(`File or folder ${on ? `on ${on}` : "on this computer"}`))
      .child(field(this.from))
      .child(div().pt(6).text_size(11.5).text_color(t.dim).truncate().child(`Relative to ${root ?? "the panel's folder"}`))
      .child(label("Save to, on this computer"))
      .child(field(this.to))
      .child(div().pt(6).text_size(11.5).text_color(t.dim).child("Absolute, ~ or relative to Downloads. End with \\ to save into a folder. Nothing is overwritten."))
      .child(h_flex().pt(18).gap(8).justify_end()
        .child(button("fs-cancel", "Cancel", false, () => closeOverlay(props().overlay)))
        .child(button("fs-save", "Save", true, () => this.submitSaveAs())));
  }

  // Pick files on this computer and copy them into a folder of the space (scp for a remote one).
  async upload(dir, cx, paths) {
    if (!isWin()) { notify({ title: "Upload", body: "Uploads are supported on Windows only", level: "warning" }); return; }
    try {
      const target = await sshTarget(this.on);
      const dest = dir ? under(this.root, dir) : this.root;
      const clean = dest.replace(/[\\/]+$/, "");
      const r = await exec("powershell", [...PS, script("upload.ps1"), target ? clean : clean.replace(/\//g, "\\"), ...(target ? ["-Target", target] : []), ...(paths?.length ? ["-Files", paths.join("|")] : [])], { timeout: 900000 });
      if (r.code !== 0) throw new Error(r.stderr.trim() || "upload failed");
      const out = r.stdout.trim();
      if (out === "cancelled") return;
      notify({ title: "Uploaded", body: `${out} → ${dir || this.root.split(/[\\/]/).pop()}`, level: "success", timeout: 4000 });
      if (this.loadFolder && this.context) { await this.loadFolder(dir || "", this.context); cx?.notify(); }
    } catch (e) { notify({ title: "Upload failed", body: String(e.message ?? e), level: "error" }); }
  }

  // One drop can reach a row and the list behind it: the innermost handler runs first, the rest are ignored.
  dropped(dir, paths, cx) {
    const now = Date.now();
    if (this.dropAt && now - this.dropAt < 400) return;
    this.dropAt = now;
    if (!paths?.length) return;
    // Paths already inside this space's folder come from the tree itself: move them. Anything else is an upload.
    const norm = p => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
    const root = norm(this.root);
    if (paths.every(p => norm(p).startsWith(root + "/"))) cx.spawn(async cx => { await this.move(dir, paths, cx); });
    else cx.spawn(async cx => { await this.upload(dir, cx, paths); });
  }

  // Move items of this tree into another folder of it (never over an existing name).
  async move(dir, paths, cx) {
    try {
      const dest = (dir ? under(this.root, dir) : this.root).replace(/[\\/]+$/, "");
      let out;
      if (this.on) {
        const r = await exec("mv", ["-n", "--", ...paths, dest], { on: this.on });
        if (r.code !== 0) throw new Error(r.stderr.trim() || "move failed");
        out = `moved:${paths.map(p => p.split("/").pop()).join(", ")}|skipped:`;
      } else {
        if (!isWin()) throw new Error("Moving is supported on Windows only");
        const r = await exec("powershell", [...PS, script("move.ps1"), dest.replace(/\//g, "\\"), paths.join("|")], { timeout: 120000 });
        if (r.code !== 0) throw new Error(r.stderr.trim() || "move failed");
        out = r.stdout.trim();
      }
      const [moved, skipped] = out.split("|").map(x => x.slice(x.indexOf(":") + 1));
      notify({ title: moved ? "Moved" : "Nothing moved", body: `${moved ? `${moved} → ${dir || "."}` : ""}${skipped ? `${moved ? " · " : ""}skipped (exists, same folder, or inside itself): ${skipped}` : ""}`, level: moved ? "success" : "warning", timeout: 4000 });
      for (const f of new Set(["", dir || "", ...this.folders])) if (f === "" || this.folders.has(f)) await this.loadFolder(f, this.context);
      cx?.notify();
    } catch (e) { notify({ title: "Move failed", body: String(e.message ?? e), level: "error" }); }
  }

  reveal(path) {
    if (this.on || !isWin()) return;
    exec("explorer.exe", ["/select," + under(this.root, path).replace(/\//g, "\\")]).catch(() => {});
  }

  rows(prefix, depth, out, t) {
    if (out.length >= TOTAL || depth > 40) return out;
    for (const entry of this.entries.get(prefix) ?? []) {
      if (out.length >= TOTAL) break;
      const path = prefix ? `${prefix}/${entry.name}` : entry.name, open = this.folders.has(path), mark = this.marks[under(this.root, path)];
      out.push(h_flex().id(`file-${path}`).h(28).flex_none().pl(8 + depth * 18).pr(8).gap(7).items_center().rounded(7).cursor_pointer().hover(s => s.bg(t.hover))
        .on_click((_e, cx) => entry.dir ? this.toggle(path, cx) : this.show(path, cx))
        // Dropping onto a folder uploads into it; onto a file, into the folder that holds it.
        .on_drop((e, cx) => this.dropped(entry.dir ? path : path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "", e.paths, cx))
        .drag_paths([isWin() && !this.on ? under(this.root, path).replace(/\//g, "\\") : under(this.root, path)], { on: this.on })
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); this.openMenu(path, entry.dir); })
        .child(entry.dir ? svg(`mods/files-plus/chevron-${open ? "down" : "right"}.svg`).size(12).flex_none().text_color(t.dim) : div().w(12).flex_none())
        .child(svg(`mods/files-plus/${entry.dir ? "folder" : "file"}.svg`).size(14).flex_none().text_color(t.muted))
        .child(div().flex_1().min_w(0).truncate().child(entry.name))
        .when(Boolean(mark), el => el.child(div().text_size(11).text_color(mark === "A" ? t.ansi2 : mark === "D" || mark === "U" ? t.ansi1 : t.blocked).child(mark))));
      if (entry.dir && open) this.rows(path, depth + 1, out, t);
    }
    return out;
  }

  // The right-click menu: this same mod opened as a popup with props { menu }.
  menu(t) {
    const m = props().menu;
    const close = () => closeOverlay(props().overlay);
    const copy = (label, text) => (_e, cx) => { cx.write_to_clipboard(text); notify({ title: label, body: text, level: "success", timeout: 2500 }); close(); };
    const items = [
      ["Download", () => { handOff(m.owner, m.on, m.root, "download", m.path); close(); }],
      ["Save as…", () => { close(); openSaveAs(m.owner, m.on, m.root, m.path); }],
      ...(m.dir ? [["Upload here…", () => { handOff(m.owner, m.on, m.root, "upload", m.path); close(); }]] : []),
      ["Copy full path", copy("Copied full path", m.full)],
      ["Copy relative path", copy("Copied relative path", m.rel)],
      ...(!m.on && m.win ? [["Reveal in Explorer", () => { handOff(m.owner, m.on, m.root, "reveal", m.path); close(); }]] : []),
    ];
    return v_flex().w_full().p(5).bg(t.popover).text_size(12.8).text_color(t.foreground)
      .child(div().px(8).pt(4).pb(6).text_size(11).text_color(t.dim).truncate().child(m.name))
      .children(items.map(([label, run], i) => h_flex().id(`fp-menu-${i}`).h(30).px(8).rounded(7).items_center().cursor_pointer()
        .hover(s => s.bg(t.hover)).on_click(run).child(label)));
  }

  openMenu(path, dir) {
    const win = isWin(), full0 = under(this.root, path);
    const full = win && !this.on ? full0.replace(/\//g, "\\") : full0;
    openOverlay({ mod: "files-plus", kind: "popup", width: 210, height: 220,
      props: { menu: { owner: this.id, path, name: path.split("/").pop(), root: this.root, on: this.on, win, dir, full, rel: path } } });
  }

  render(cx) {
    if (props()?.menu) return this.menu(theme());
    if (props()?.saveAs) return this.saveAsDialog(theme());
    if (key() !== this.context?.key) this.refresh(cx);
    else this.refreshIfDue(cx);
    const t = theme();
    const font = this.code ? settings() : null;
    const bare = props()?.bare === true;
    return v_flex().id("files").size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(13)
      .when(!bare, el => el.rounded(10).bg(t.background).border_1().border_color(t.border))
      .child(h_flex().h(bare ? 32 : 42).flex_none().px(14).gap(8).items_center()
        .when(bare, el => el.text_size(12.5))
        .when(!bare, el => el.border_b(1).border_color(t.border))
        .when(Boolean(this.file), el => el.child(div().id("files-back").w(20).cursor_pointer().text_color(t.muted).on_click((_e, cx) => { this.show(null); cx.notify(); }).child("←")))
        .child((bare ? div().font_medium() : div().font_semibold()).child("Files"))
        .child(div().flex_1().min_w(0).truncate().text_right().text_size(bare ? 12.5 : 12).text_color(t.dim).child(this.file ?? this.root?.split(/[\\/]/).pop() ?? ""))
        .when(!this.file && Boolean(this.root), el => el.child(div().id("files-save").px(6).cursor_pointer().text_color(t.muted).hover(s => s.text_color(t.foreground)).on_click(() => openSaveAs(this.id, this.on, this.root, "")).child("Save as")))
      .when(!this.file && Boolean(this.root), el => el.child(div().id("files-up").px(6).cursor_pointer().text_color(t.muted).hover(s => s.text_color(t.foreground)).on_click((_e, cx) => { cx.spawn(async cx => { await this.upload("", cx); }); }).child("Upload")))
        .when(Boolean(this.file), el => el
          .child(div().id("files-dl").px(6).cursor_pointer().text_color(t.muted).hover(s => s.text_color(t.foreground)).on_click((_e, cx) => { cx.spawn(async () => { await this.download(this.file); }); }).child("Download"))
          .child(div().id("files-save-file").px(6).cursor_pointer().text_color(t.muted).hover(s => s.text_color(t.foreground)).on_click(() => openSaveAs(this.id, this.on, this.root, this.file)).child("Save as"))
          .when(!this.on, el => el.child(div().id("files-reveal").px(6).cursor_pointer().text_color(t.muted).hover(s => s.text_color(t.foreground)).on_click(() => this.reveal(this.file)).child("Reveal")))))
      .when(!this.file, el => el.child(v_flex().id("files-tree").flex_1().min_h(0).overflow_y_scrollbar().p(6).on_drop((e, cx) => this.dropped("", e.paths, cx)).children(this.rows("", 0, [], t))
        .when(Boolean(this.error) || !this.entries.get("")?.length, el => el.child(div().p(8).text_size(12).text_color(t.dim).child(this.error || (this.loading ? "Loading files…" : this.root ? "No files" : "No folder"))))
        .when(this.limited, el => el.child(div().p(8).text_size(11).text_color(t.dim).child("File list limited to 500 entries per folder and 5,000 total")))))
      .when(Boolean(this.file), el => el.child(this.image
        ? div().id("files-image").flex_1().min_h(0).p(12).flex().items_center().justify_center().overflow_hidden().child(image(this.image).max_w_full().max_h_full())
        : this.code
        ? Editor.new(this.code).font_family(font.font_family).text_size(font.font_size).flex_1().min_h(0)
        : div().p(12).text_color(t.dim).child(this.fileError || (this.imageLoading ? "Loading image…" : "Loading file…"))))
      .children(this.transferBars(t));
  }
}
