// Сервер онлайн-комнат для игр. Статика отдаётся из public/, а /api/room/<id>/ws — WebSocket в комнату.
import { DurableObject } from "cloudflare:workers";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const m = url.pathname.match(/^\/api\/room\/([a-z0-9]{4,16})\/ws$/);
    if (m) {
      if (request.headers.get("Upgrade") !== "websocket") return new Response("Expected websocket", { status: 426 });
      const stub = env.ROOM.get(env.ROOM.idFromName(m[1]));
      return stub.fetch(request);
    }
    if (url.pathname.startsWith("/api/")) return new Response("Not found", { status: 404 });
    return env.ASSETS.fetch(request);
  },
};

const MAX_TEAMS = 8;
const GRACE = 20000; // сколько ждать вернувшуюся команду в лобби, прежде чем убрать её из списка
const clean = (s, n = 24) => String(s ?? "").replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, n);

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.st = null;
    this.saveT = null;
    ctx.blockConcurrencyWhile(async () => {
      this.st = (await ctx.storage.get("st")) || {
        owner: null, teams: [], phase: "lobby", settings: { cnt: 25, gap: 2.5, k: 3, cats: null }, nextNo: 1,
        rounds: [], dict: { idx: 0, paused: false, done: false }, cur: 0, created: Date.now(),
      };
      // у каждой команды постоянный номер: по ссылке ?t=<номер> в неё можно вернуться с любого устройства
      if (!this.st.nextNo) this.st.nextNo = 1;
      for (const t of this.st.teams) if (!t.no) t.no = this.st.nextNo++;
      for (let k = 0; k < this.st.rounds.length; k++) {
        const r = this.st.rounds[k];
        if (!r.pics) r.pics = (await ctx.storage.get("pics" + k)) || r.w.map(() => []);
      }
    });
  }

  async fetch(request) {
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1]);
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  // ---- хранение ----
  save(now) {
    const write = async () => {
      this.saveT = null;
      const rounds = this.st.rounds.map(({ pics, ...rest }) => rest);
      await this.ctx.storage.put("st", { ...this.st, rounds });
      for (let k = 0; k < this.st.rounds.length; k++) await this.ctx.storage.put("pics" + k, this.st.rounds[k].pics);
    };
    if (now) { clearTimeout(this.saveT); return write(); }
    if (!this.saveT) this.saveT = setTimeout(write, 1500);
  }

  // ---- рассылка ----
  pub(full) {
    const st = this.st;
    return { ...st, rounds: st.rounds.map((r) => (full ? r : { ...r, pics: undefined })) };
  }
  send(ws, obj) { try { ws.send(JSON.stringify(obj)); } catch (e) {} }
  all(obj, except) {
    const s = JSON.stringify(obj);
    for (const ws of this.ctx.getWebSockets()) if (ws !== except) { try { ws.send(s); } catch (e) {} }
  }
  sync(full) { this.all({ t: full ? "full" : "state", st: this.pub(full) }); this.save(); }

  // ---- правила ----
  n() { return this.st.teams.length; }
  drawerIdx() { const n = this.n(); return n ? this.st.rounds.length % n : 0; }
  curRound() { return this.st.rounds[this.st.rounds.length - 1]; }
  others(r) { const o = []; for (let j = 1; j < r.n; j++) o.push((r.d + j) % r.n); return o; }
  limit(r) { return Math.min(r.w.length, r.k * (r.n - 1)); }
  nextAsker(r) { const o = this.others(r); return o[(r.q || []).length % (r.n - 1)]; }
  live(cid) { return this.ctx.getWebSockets().some((w) => w.readyState === 1 && (w.deserializeAttachment() || {}).cid === cid); }
  drop(cid, kicked) {
    const st = this.st, at = st.teams.findIndex((x) => x.cid === cid);
    if (at < 0 || cid === st.owner || st.phase !== "lobby") return false;
    const [t] = st.teams.splice(at, 1);
    st.gone = (st.gone || []).filter((x) => x.cid !== cid);
    if (!kicked) st.gone.push({ cid, no: t.no, name: t.name, at });
    for (const w of this.ctx.getWebSockets()) {
      const a = w.deserializeAttachment() || {};
      if (a.cid === cid) { if (kicked) this.send(w, { t: "kicked" }); w.serializeAttachment({ cid: null }); }
    }
    return true;
  }
  async alarm() {
    const st = this.st;
    if (st.phase !== "lobby") return;
    const now = Date.now(); let ch = false, next = 0;
    for (const t of [...st.teams]) {
      if (!t.off) continue;
      if (this.live(t.cid)) { delete t.off; continue; }
      if (now - t.off >= GRACE) ch = this.drop(t.cid) || ch; else next = Math.max(next, t.off + GRACE);
    }
    if (next) await this.ctx.storage.setAlarm(next + 200);
    if (ch) this.sync();
  }
  act(r, i, a, t) {
    r.q = r.q || []; r.o = r.o || {};
    if (!(i >= 0 && i < r.w.length)) return;
    if (a === "ok" || a === "bad") {
      const q = r.q.find((x) => x.i === i);
      if (q) { if (q.res === a) r.q = r.q.filter((x) => x !== q); else q.res = a; }
      else { if (r.q.length >= this.limit(r)) return; r.q.push({ i, a: this.others(r)[r.q.length % (r.n - 1)], res: a }); }
      delete r.o[i];
    } else if (a === "give") {
      if (t === "auto") delete r.o[i]; else { const v = +t; if (v >= -1 && v < r.n) r.o[i] = v; }
    }
  }

  async webSocketMessage(ws, raw) {
    let m; try { m = JSON.parse(raw); } catch (e) { return; }
    const st = this.st;
    if (m.t === "hello") {
      let cid = clean(m.cid, 40);
      if (!cid) return;
      const no = Math.floor(+m.tno) || 0;
      let team = (no && st.teams.find((x) => x.no === no)) || st.teams.find((x) => x.cid === cid);
      if (team) { cid = team.cid; delete team.off; }
      // команда вышла из лобби и вернулась — восстанавливаем её номер, имя и место в списке
      st.gone = st.gone || [];
      const g = !team && st.phase === "lobby" ? st.gone.find((x) => (no && x.no === no) || x.cid === cid) : null;
      if (g) {
        st.gone = st.gone.filter((x) => x !== g);
        cid = g.cid;
        team = { cid, no: g.no, name: g.name, ready: false };
        st.teams.splice(Math.min(g.at, st.teams.length), 0, team);
      }
      ws.serializeAttachment({ cid });
      if (!team) {
        if (st.phase !== "lobby") return this.send(ws, { t: "err", code: "started", m: "Игра в этой комнате уже идёт" });
        if (st.teams.length >= MAX_TEAMS) return this.send(ws, { t: "err", code: "full", m: "В комнате уже 8 команд" });
        if (!st.owner) st.owner = cid;
        team = { cid, no: st.nextNo++, name: clean(m.name) || "Команда " + (st.teams.length + 1), ready: false };
        st.teams.push(team);
      }
      this.send(ws, { t: "full", st: this.pub(true), you: cid });
      this.all({ t: "state", st: this.pub(false) }, ws);
      this.save();
      return;
    }
    const cid = (ws.deserializeAttachment() || {}).cid;
    const me = st.teams.findIndex((x) => x.cid === cid);
    if (me < 0) return;
    const isOwner = cid === st.owner;
    const r = this.curRound();
    const isDrawer = st.phase !== "lobby" && st.phase !== "ready" ? (r && r.d === me) : me === this.drawerIdx();

    switch (m.t) {
      case "name": st.teams[me].name = clean(m.name) || "Команда " + (me + 1); return this.sync();
      case "ready": st.teams[me].ready = !!m.v; return this.sync();
      case "order": {
        if (!isOwner || st.phase !== "lobby" || !Array.isArray(m.cids)) return;
        const byId = new Map(st.teams.map((x) => [x.cid, x]));
        const next = m.cids.map((c) => byId.get(c)).filter(Boolean);
        if (next.length !== st.teams.length) return;
        st.teams = next; return this.sync();
      }
      case "settings":
        if (!isOwner) return;
        st.settings = { cnt: Math.max(5, Math.min(50, +m.cnt || 25)), gap: Math.max(1, Math.min(10, +m.gap || 2.5)), k: Math.max(1, Math.min(10, +m.k || 3)), cats: Array.isArray(m.cats) ? m.cats.slice(0, 30).map((c) => clean(c, 40)) : null };
        return this.sync();
      case "begin":
        if (!isOwner || st.phase !== "lobby" || st.teams.length < 2) return;
        if (st.teams.some((x) => x.cid !== st.owner && !x.ready)) return;
        st.phase = "ready"; return this.sync();
      case "start": {
        if (st.phase !== "ready" || me !== this.drawerIdx() || !Array.isArray(m.words) || !m.words.length) return;
        const words = m.words.slice(0, 50).map((w) => clean(w, 40));
        st.rounds.push({ d: me, n: st.teams.length, k: st.settings.k, w: words, q: [], o: {}, draw: 1, ar: Math.max(0.3, Math.min(2, +m.ar || 0.5)), pics: words.map(() => []) });
        st.phase = "draw"; st.dict = { idx: 0, paused: false, done: false }; st.cur = 0;
        return this.sync(true);
      }
      case "tick": if (st.phase === "draw" && isDrawer) { st.dict.idx = +m.idx || 0; this.all({ t: "tick", idx: st.dict.idx }, ws); this.save(); } return;
      case "pause": if (st.phase === "draw" && isDrawer) { st.dict.paused = !!m.v; this.all({ t: "pause", v: st.dict.paused }, ws); } return;
      case "dictdone": if (st.phase === "draw" && isDrawer) { st.dict.done = true; this.all({ t: "dictdone" }, ws); this.save(); } return;
      case "cur": if (st.phase === "draw" && isDrawer) { st.cur = +m.ci || 0; this.all({ t: "cur", ci: st.cur }, ws); } return;
      case "sb": case "sp": case "undo": {
        if (st.phase !== "draw" || !isDrawer || !r) return;
        const ci = +m.ci; const pics = r.pics[ci]; if (!pics) return;
        if (m.t === "sb" && Array.isArray(m.p)) pics.push(m.p.slice(0, 2).map(Number));
        else if (m.t === "sp" && Array.isArray(m.pts) && pics.length) { const s = pics[pics.length - 1]; for (const v of m.pts.slice(0, 4000)) s.push(Number(v)); }
        else if (m.t === "undo") pics.pop();
        this.all({ t: m.t, ci, p: m.p, pts: m.pts }, ws); this.save(); return;
      }
      case "end": {
        if (st.phase !== "draw" || !(isDrawer || isOwner) || !r) return;
        const cut = Math.max(1, Math.min(r.w.length, st.dict.done ? r.w.length : +m.n || st.dict.idx || r.w.length));
        r.w = r.w.slice(0, cut); r.pics = r.pics.slice(0, cut);
        st.phase = "count"; this.sync(true); return this.save(true);
      }
      case "act": {
        if (st.phase !== "count" && st.phase !== "ready") return;
        const k = Number.isInteger(m.k) ? m.k : st.rounds.length - 1; const rr = st.rounds[k];
        if (!rr || !(rr.d === me || isOwner)) return;
        this.act(rr, +m.i, m.a, m.tt); return this.sync();
      }
      case "leave": if (this.drop(cid)) { const g = st.gone.find((x) => x.cid === cid); if (g) st.gone = st.gone.filter((x) => x !== g); this.sync(); } return;
      case "kick": if (isOwner && this.drop(clean(m.cid, 40), true)) this.sync(); return;
      case "sel": {
        if (st.phase !== "count" || !r) return;
        if (!(me === r.d || me === this.nextAsker(r) || isOwner)) return;
        const i = Math.floor(+m.i); st.sel = { k: st.rounds.length - 1, i: i >= 0 && i < r.w.length ? i : -1 };
        this.all({ t: "sel", ...st.sel }); return;
      }
      case "next":
        if (st.phase !== "count" || !r) return;
        if ((r.q || []).length < this.limit(r) && !isOwner) return;
        st.phase = "ready"; st.sel = null; return this.sync();
      case "reset":
        if (!isOwner) return;
        st.phase = "lobby"; st.rounds = []; st.teams.forEach((x) => (x.ready = false));
        await this.ctx.storage.deleteAll(); return this.sync(true);
    }
  }

  async webSocketClose(ws) {
    try { ws.close(); } catch (e) {}
    const cid = (ws.deserializeAttachment() || {}).cid, st = this.st;
    if (!cid || st.phase !== "lobby" || cid === st.owner) return;
    const t = st.teams.find((x) => x.cid === cid);
    if (!t || this.live(cid)) return;
    t.off = Date.now(); this.sync();
    await this.ctx.storage.setAlarm(t.off + GRACE + 200);
  }
  async webSocketError(ws) { try { ws.close(); } catch (e) {} }
}
