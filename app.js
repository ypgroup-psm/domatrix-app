/* app.js: the whole app. tools/site.js puts src/Engine.gs and src/Actions.gs in the place marked CORE,
   so the device follows the same rules as the server, also without internet. */
{
/** Engine.gs
 * ----------------------------------------------------------------
 * Who may see what, and who is free when. Pure logic, no Google calls.
 * The build puts this file and Actions.gs into the app page as they are, so the
 * screen and the server always follow the same rules, also without internet.
 * D = the data: {users, projects, tasks, events, reqs, rules, buffer, cap, now:{date,min}}
 * ----------------------------------------------------------------
 */
const Eng = {
  add: (s, n) => { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); },
  dow: s => new Date(s + 'T00:00:00Z').getUTCDay(),
  gap: (a, b) => Math.round((new Date(b + 'T00:00:00Z') - new Date(a + 'T00:00:00Z')) / 864e5),
  user: (D, i) => D.users.find(u => u.id === i),
  role: (D, i) => { const u = Eng.user(D, i); return u ? u.role : ''; },
  owner: (D, v) => ['md', 'owner'].includes(Eng.role(D, v)),
  walker: (D, v) => ['con', 'pm'].includes(Eng.role(D, v)),
  famSee: (D, v) => { const u = Eng.user(D, v); return !!u && u.role === 'owner' && !!u.fam; },
  seeProj: (D, p, v) => { const u = Eng.user(D, v); return !!u && (Eng.owner(D, v) || !!p.shared || (u.role !== 'guest' && (u.co === 'all' || p.co === u.co))); },
  seeTask: (D, t, v) => { if (t.space !== 'team') return t.who === v || (v === 'md' && t.space === 'work' && !!t.share); const p = D.projects.find(x => x.id === t.proj); return !!p && Eng.seeProj(D, p, v); },
  /* guests change only tasks assigned to them; nobody edits another person's own list */
  editTask: (D, t, v) => Eng.seeTask(D, t, v) && (t.space !== 'team' ? t.who === v : Eng.role(D, v) !== 'guest' || t.who === v),
  editProj: (D, p, v) => Eng.seeProj(D, p, v) && (Eng.owner(D, v) || Eng.role(D, v) === 'pm' || (p.lead === v && Eng.role(D, v) !== 'guest')),
  seeEvent: (D, e, v) => !e.masked && ((e.who.includes(v) && (e.kind !== 'personal' || e.who[0] === v)) || (e.kind === 'personal' && !e.secret && e.who[0] === 'md' && Eng.famSee(D, v))),
  /* everything that keeps person p busy on a date, as seen when viewer v books */
  busy: (D, p, date, v, skip) => {
    const l = D.events.filter(e => e.date === date && e.who.includes(p));
    for (const r of D.reqs) if (r.id !== skip && (r.status === 'pending' || r.status === 'suggested') && r.date === date && r.who.includes(p)) l.push({ id: r.id, date, s: r.s, e: r.s + r.dur, title: r.title, who: r.who, by: r.by, kind: 'request' });
    if (p === 'md') for (const r of D.rules) if (r.kind !== 'office' && r.days.includes(Eng.dow(date)) && !(r.kind === 'walk' && Eng.walker(D, v))) l.push({ id: r.id, date, s: r.s, e: r.e, title: r.label, who: ['md'], kind: r.kind === 'walk' ? 'walk' : 'personal', rule: 1 });
    return l.sort((a, b) => a.s - b.s);
  },
  /* free ranges. The gap goes around every busy time alike, so its size never tells staff what kind it is. */
  free: (D, p, date, v, skip) => {
    const o = D.rules.find(r => r.kind === 'office'), dw = Eng.dow(date);
    let f = o && o.days.includes(dw) ? [[o.s, o.e]] : [];
    if (Eng.walker(D, v)) for (const r of D.rules) if (r.kind === 'walk' && r.days.includes(dw)) f.push([r.s, r.e]);
    f.sort((a, b) => a[0] - b[0]);
    f = f.reduce((a, x) => { const l = a[a.length - 1]; if (l && x[0] <= l[1]) l[1] = Math.max(l[1], x[1]); else a.push(x.slice()); return a; }, []);
    const now = date < D.now.date ? 1440 : date === D.now.date ? D.now.min : 0, g = +D.buffer || 0;
    const cut = [[0, now]].concat(Eng.busy(D, p, date, v, skip).map(b => [b.s - g, b.e + g]));
    for (const c of cut) f = f.flatMap(([s, e]) => c[1] <= s || c[0] >= e ? [[s, e]] : [[s, c[0]], [c[1], e]].filter(x => x[1] > x[0]));
    return f.map(([s, e]) => [Math.ceil(s / 15) * 15, Math.floor(e / 15) * 15]).filter(x => x[1] - x[0] >= 15);
  },
  joint: (D, ps, date, v, skip) => ps.map(p => Eng.free(D, p, date, v, skip)).reduce((a, b) => a.flatMap(x => b.map(y => [Math.max(x[0], y[0]), Math.min(x[1], y[1])])).filter(x => x[1] > x[0])),
  starts: (D, ps, date, dur, v, skip) => Eng.joint(D, ps, date, v, skip).flatMap(([s, e]) => { const o = []; for (; s + dur <= e; s += 15) o.push(s); return o; }),
  nextSlots: (D, ps, dur, v, n, skip) => { const o = []; for (let i = 0; i < 21 && o.length < n; i++) { const d = Eng.add(D.now.date, i); for (const [s, e] of Eng.joint(D, ps, d, v, skip)) if (e - s >= dur && o.length < n) o.push({ d, s, e }); } return o; },
  limit: (D, by) => { const u = Eng.user(D, by); return u ? +u.inst || 0 : 0; },
  autos: (D, date) => D.events.filter(e => e.date === date && e.auto && Eng.limit(D, e.by) !== 999).length,
  instant: (D, by, dur, date) => by === 'md' || Eng.limit(D, by) === 999 || (dur <= Eng.limit(D, by) && (D.capped ? !D.capped.includes(date) : Eng.autos(D, date) < D.cap)),
  clash: (D, r) => r.who.some(p => Eng.busy(D, p, r.date, r.by, r.id).some(b => b.s < r.s + r.dur && b.e > r.s)),
  /* tasks linked with "starts after" move later when they would overlap; returns the moved ones */
  push: (D, id) => {
    const seen = new Set([id]), moved = [];
    const go = i => { const p = D.tasks.find(t => t.id === i); if (!p || !p.due) return; for (const t of D.tasks.filter(t => t.after === i && !seen.has(t.id))) { const s = t.start || t.due; if (s && s <= p.due) { const k = Eng.gap(s, p.due) + 1; t.start = Eng.add(s, k); t.due = Eng.add(t.due, k); seen.add(t.id); moved.push(t); go(t.id); } } };
    go(id); return moved;
  }
};

/** Actions.gs
 * ----------------------------------------------------------------
 * Every change a person can make. Each action checks who asks and what they sent;
 * the screen's own checks are only for comfort. Act.x(D, v, a): D data, v person, a input.
 * The app also runs the task actions on the device, so they work without internet, and
 * sends them later. a.when = when the change was made, a.base or a.was = what the person
 * saw then. See Same below for what happens when somebody else changed it too.
 * This file is public (it is part of the app page): no secrets here.
 * ----------------------------------------------------------------
 */
const Chk = {
  no(m) { const e = new Error(m); e.user = true; throw e; },
  text: (s, max, need) => { const t = String(s === undefined || s === null ? '' : s).trim().slice(0, max); if (need && !t) Chk.no('Please fill in the name or title.'); return t; },
  one: (v, list, m) => list.includes(v) ? v : Chk.no(m || 'That choice is not available.'),
  date: (s, opt) => { if (opt && !s) return ''; const t = String(s); if (!/^20\d\d-\d\d-\d\d$/.test(t) || isNaN(new Date(t + 'T00:00:00Z')) || new Date(t + 'T00:00:00Z').toISOString().slice(0, 10) !== t) Chk.no('That date is not valid.'); return t; },
  int: (n, a, b) => { const x = Number(n); return Number.isInteger(x) && x >= a && x <= b ? x : Chk.no('That time or number is not valid.'); },
  find: (l, id) => l.find(x => x.id === id) || Chk.no('This was removed or changed by someone else.'),
  md: v => { if (v !== 'md') Chk.no('Only the MD can change this.'); },
  id: () => 'x' + Utilities.getUuid().replace(/-/g, '').slice(0, 12),
  newId: (D, tab, id) => typeof id === 'string' && /^x[a-z0-9]{6,20}$/.test(id) && !D[tab].some(x => x.id === id) ? id : Chk.id(),
  who: (D, l, v) => { const o = [...new Set(['md', v].concat(Array.isArray(l) ? l : []))]; if (o.some(p => !(Eng.user(D, p) || {}).on)) Chk.no('One of these people is no longer active.'); return o; }
};
const ROLES = ['md', 'owner', 'hr', 'pm', 'con', 'res', 'staff', 'guest'], COS = ['resort', 'prop', 'hosp'], CATS = ['con', 'res', 'hr', 'x'], STATUS = ['todo', 'doing', 'review', 'done'], PRI = ['Normal', 'High', 'Urgent'], MOODS = ['', 'happy', 'party', 'think', 'worry', 'wow', 'sleep'], LENGTHS = [15, 30, 45, 60, 90, 120];

/* the parts of a drawn person (site/avatar.js draws them), and how many colours each has */
const LOOK = {
  hair: ['none', 'buzz', 'short', 'side', 'spiky', 'curly', 'afro', 'fringe', 'bob', 'long', 'wavy', 'ponytail', 'bun', 'pigtails', 'braid', 'mohawk', 'spikes', 'flame', 'troll', 'quiff', 'spacebuns', 'dreads', 'sprout'],
  wear: ['tee', 'stripes', 'shirt', 'polo', 'suit', 'hoodie', 'vneck', 'dress', 'collar', 'resort', 'vest', 'chef', 'apron'],
  face: ['smile', 'laugh', 'wink', 'calm', 'wow', 'smirk'],
  extra: ['none', 'blush', 'freckles', 'earrings'],
  beard: ['none', 'stubble', 'moustache', 'goatee', 'full'],
  glasses: ['none', 'round', 'square', 'sun'],
  hat: ['none', 'cap', 'beanie', 'sunhat', 'helmet', 'chef', 'scarf', 'band', 'flower', 'party', 'crown'],
  pet: ['none', 'cat', 'dog', 'rabbit', 'bird', 'turtle', 'elephant', 'monkey', 'fish', 'dragon', 'unicorn', 'phoenix', 'ninetails', 'kraken', 'serpent', 'yeti', 'ghost']
}, TINTS = { skin: 6, hairc: 18, wearc: 18, hatc: 18, back: 13 }, FACES = ['happy', 'laugh', 'wink', 'think', 'wow', 'worry', 'sleep', 'party', 'cool', 'love', 'calm'];

/* Two people changed one task. Changes to different things are both kept. For the same thing the
   newer change wins, and the person who syncs is told (D.flags). */
const Same = {
  PARTS: [['title', ['title']], ['place', ['space', 'proj', 'after', 'share']], ['status', ['status']], ['person', ['who']], ['priority', ['pri']], ['dates', ['start', 'due', 'ms']], ['mood', ['mood']], ['notes', ['note']], ['subtasks', ['subs']]],
  eq: (a, b, keys) => keys.every(k => JSON.stringify(a[k] || '') === JSON.stringify(b[k] || '')),
  flag(D, t, what, mine) { D.flags.push({ id: t.id, title: t.title, what, mine }); return mine; },
  merge(D, old, x, base, when) {
    const o = Object.assign({}, x);
    for (const [what, keys] of Same.PARTS) {
      if (Same.eq(x, old, keys)) continue;
      const mine = !Same.eq(x, base, keys) && (Same.eq(old, base, keys) || Same.flag(D, old, what, when >= (old.at || 0)));
      if (!mine) keys.forEach(k => { o[k] = old[k]; });
    }
    return o;
  }
};

const Act = {
  /* ---- tasks ---- */
  taskSave(D, v, a) {
    const old = a.id ? D.tasks.find(t => t.id === a.id) : null;
    if (old && !Eng.editTask(D, old, v)) Chk.no('You cannot change this task.');
    if (!old && a.base) Chk.no('Someone else deleted this task before your change arrived.');
    if (old && a.fresh) return old.id; /* a new task that was sent twice */
    const x = old && a.base ? Same.merge(D, old, a.task || {}, a.base, a.when) : a.task || {};
    const space = Chk.one(x.space, v === 'md' ? ['team', 'work', 'family'] : ['team', 'work']);
    const t = { id: old ? old.id : Chk.newId(D, 'tasks', a.id), title: Chk.text(x.title, 140, true), space, proj: '', status: Chk.one(x.status, STATUS), who: v, pri: Chk.one(x.pri, PRI), start: Chk.date(x.start, true), due: Chk.date(x.due, true), after: '', ms: false, mood: Chk.one(x.mood || '', MOODS), share: space === 'work' && v !== 'md' && !!x.share, note: Chk.text(x.note, 4000), subs: (Array.isArray(x.subs) ? x.subs : []).slice(0, 60).map(s => ({ t: Chk.text(s.t, 200), d: !!s.d })).filter(s => s.t), rev: old ? old.rev + 1 : 1, at: Math.max((old && old.at) || 0, a.when || D.ts) };
    if (space === 'team') {
      const p = Chk.find(D.projects, x.proj); if (!Eng.seeProj(D, p, v)) Chk.no('Choose a project.');
      t.proj = p.id; t.who = x.who; t.ms = !!x.ms;
      const u = Eng.user(D, t.who); if (!u || (!u.on && !(old && old.who === t.who))) Chk.no('Choose who does this task.');
      if (!Eng.seeProj(D, p, u.id)) Chk.no(u.name + ' cannot see this project. Share the project or choose someone else.');
      if (Eng.role(D, v) === 'guest' && (!old || t.who !== v || t.proj !== old.proj)) Chk.no('Guests can only update tasks assigned to them.');
      if (x.after) {
        const f = Chk.find(D.tasks, x.after); if (f.proj !== t.proj) Chk.no('Linked tasks must be in the same project.');
        for (let q = f, c = 0; q && c < 500; c++) { if (q.id === t.id) Chk.no('These two tasks would wait for each other. Choose another task.'); q = D.tasks.find(y => y.id === q.after); }
        t.after = f.id;
      }
    }
    if (t.start && !t.due) t.due = t.start; if (t.ms) t.start = t.due;
    if (t.start && t.start > t.due) Chk.no('The due date must be on or after the start.');
    /* a task that leaves its project also leaves its links */
    if (old && old.proj !== t.proj) D.tasks.filter(y => y.after === t.id).forEach(y => { y.after = ''; Act.stamp(D, y, a); });
    Db.put(D, 'tasks', t); Act.moved(D, t.id, a); return t.id;
  },
  stamp(D, t, a) { t.rev++; t.at = Math.max(t.at || 0, a.when || D.ts); Db.put(D, 'tasks', t); return t.id; },
  moved(D, id, a) { Eng.push(D, id).forEach(t => Act.stamp(D, t, a)); },
  mine(D, v, id) { const t = Chk.find(D.tasks, id); if (!Eng.editTask(D, t, v)) Chk.no('You cannot change this task.'); return t; },
  taskStatus(D, v, a) { const t = Act.mine(D, v, a.id), s = Chk.one(a.status, STATUS); if (t.status === s) return t.id; if (a.was && a.was !== t.status && !Same.flag(D, t, 'status', a.when >= t.at)) return t.id; t.status = s; return Act.stamp(D, t, a); },
  taskSub(D, v, a) { const t = Act.mine(D, v, a.id), at = t.subs[Chk.int(a.n, 0, 59)], s = !a.t || (at && at.t === a.t) ? at : t.subs.find(x => x.t === a.t); if (!s) Chk.no('Someone else removed or renamed this subtask.'); if (s.d === !!a.d) return t.id; s.d = !!a.d; return Act.stamp(D, t, a); },
  taskDates(D, v, a) {
    const t = Act.mine(D, v, a.id); if (a.was && !Same.eq(a.was, t, ['start', 'due'])) { if (!Same.flag(D, t, 'dates', a.when >= t.at)) return t.id; t.start = Chk.date(a.was.start, true); t.due = Chk.date(a.was.due, true); }
    if (!t.due) Chk.no('This task has no dates yet.');
    t.start = Eng.add(t.start || t.due, Chk.int(a.ds, -3000, 3000)); t.due = Eng.add(t.due, Chk.int(a.de, -3000, 3000)); if (t.ms) t.start = t.due;
    if (t.start > t.due) Chk.no('The due date must be on or after the start.');
    Act.stamp(D, t, a); Act.moved(D, t.id, a); return t.id;
  },
  taskDel(D, v, a) {
    const t = Act.mine(D, v, a.id); if (Eng.role(D, v) === 'guest' && t.space === 'team') Chk.no('Guests cannot delete project tasks.');
    if (a.was && a.was !== t.rev && t.at > a.when) { Same.flag(D, t, 'deleted', false); return t.id; }
    Db.del(D, 'tasks', t.id); D.tasks.filter(y => y.after === t.id).forEach(y => { y.after = ''; Act.stamp(D, y, a); }); return t.id;
  },
  /* undo: puts earlier versions of tasks back, each through the same checks as a normal save */
  taskUndo(D, v, a) {
    (Array.isArray(a.remove) ? a.remove : []).slice(0, 5).forEach(id => { if (D.tasks.some(t => t.id === id)) Act.taskDel(D, v, { id, when: a.when }); });
    const l = (Array.isArray(a.tasks) ? a.tasks : []).slice(0, 200), bases = a.bases || {};
    /* first without links, so the order does not matter */
    l.forEach(t => Act.taskSave(D, v, { id: t.id, task: Object.assign({}, t, { after: '' }), base: bases[t.id], when: a.when }));
    l.forEach(t => { if (!t.after || !D.tasks.some(x => x.id === t.after)) return; const c = Act.mine(D, v, t.id), f = D.tasks.find(x => x.id === t.after); if (f.proj !== c.proj) return; for (let q = f, n = 0; q && n < 500; n++) { if (q.id === c.id) return; q = D.tasks.find(y => y.id === q.after); } c.after = t.after; Db.put(D, 'tasks', c); });
    return '';
  },
  projectSave(D, v, a) {
    const old = a.id ? Chk.find(D.projects, a.id) : null, x = a.project || {}, r = Eng.role(D, v), me = Eng.user(D, v);
    if (r === 'guest' || (old && !Eng.editProj(D, old, v))) Chk.no('You cannot change this project.');
    const p = { id: old ? old.id : Chk.id(), name: Chk.text(x.name, 80, true), cat: Chk.one(x.cat, CATS), co: Chk.one(x.co, COS), lead: x.lead, shared: !!x.shared, arch: !!x.arch };
    if (!Eng.owner(D, v) && me.co !== 'all' && p.co !== me.co && !(old && old.co === p.co)) Chk.no('Choose your own company.');
    const u = Eng.user(D, p.lead); if (!u || !Eng.seeProj(D, p, p.lead)) Chk.no('The lead must be able to see this project.');
    /* nobody keeps a task in a project they can no longer open */
    if (old && D.tasks.some(t => t.proj === p.id && t.status !== 'done' && !Eng.seeProj(D, p, t.who))) Chk.no('Some open tasks belong to people who could no longer see this project. Reassign them first.');
    Db.put(D, 'projects', p); return p.id;
  },
  /* ---- meetings ---- */
  book(D, v, a) {
    const who = Chk.who(D, a.who, v), date = Chk.date(a.date), dur = Chk.one(Number(a.dur), LENGTHS), s = Chk.int(a.s, 0, 1439), title = Chk.text(a.title, 100, true), note = Chk.text(a.note, 1000);
    if (date > Eng.add(D.now.date, View.DAYS_AHEAD)) Chk.no('Please choose a date in the next ' + View.DAYS_AHEAD + ' days.');
    if (!Eng.starts(D, who, date, dur, v).includes(s)) Chk.no('That time was just taken. Please choose another one.');
    const now = Eng.instant(D, v, dur, date), r = { id: Chk.id(), by: v, title, who, date, s, dur, status: now ? 'confirmed' : 'pending', note };
    if (v !== 'md') Db.put(D, 'reqs', r);
    if (now) Act.confirm(D, r, v !== 'md'); else D.mails.push(['md', 'New request: ' + title, P_(D, v) + ' asks for ' + When_(r) + '.' + (note ? '\n\n' + note : '')]);
    return r.id;
  },
  confirm(D, r, auto) { const e = Db.put(D, 'events', { id: Chk.id(), rid: D.reqs.some(x => x.id === r.id) ? r.id : '', date: r.date, s: r.s, e: r.s + r.dur, title: r.title, who: r.who, kind: 'work', by: r.by, auto: !!auto, gid: '' }); D.toCal.push(e); return e; },
  answer(D, v, a, need, status) {
    const r = Chk.find(D.reqs, a.id); if (r.status !== need) Chk.no('This request was already answered.');
    if (status === 'confirmed') {
      if (r.date < D.now.date || (r.date === D.now.date && r.s < D.now.min)) Chk.no('That time has passed. Suggest another time.');
      if (r.who.some(p => !(Eng.user(D, p) || {}).on)) Chk.no('One of these people is no longer active.');
      if (Eng.clash(D, r)) Chk.no('That time is no longer free. Suggest another time.');
      Act.confirm(D, r);
    }
    r.status = status; Db.put(D, 'reqs', r); return r;
  },
  approve(D, v, a) { Chk.md(v); const r = Act.answer(D, v, a, 'pending', 'confirmed'); D.mails.push([r.by, 'Confirmed: ' + r.title, When_(r) + ' is confirmed.']); return r.id; },
  decline(D, v, a) { Chk.md(v); const r = Act.answer(D, v, a, 'pending', 'denied'); D.mails.push([r.by, 'Not possible: ' + r.title, When_(r) + ' does not work. Please ask for another time in Domatrix.']); return r.id; },
  suggest(D, v, a) {
    Chk.md(v); const r = Chk.find(D.reqs, a.id), date = Chk.date(a.date), s = Chk.int(a.s, 0, 1439); if (r.status !== 'pending') Chk.no('This request was already answered.');
    if (!Eng.starts(D, r.who, date, r.dur, r.by, r.id).includes(s)) Chk.no('That time was just taken. Please choose another one.');
    Object.assign(r, { date, s, status: 'suggested' }); Db.put(D, 'reqs', r); D.mails.push([r.by, 'New time offered: ' + r.title, 'The MD offers ' + When_(r) + '. Open Domatrix to accept it.']); return r.id;
  },
  accept(D, v, a) { if (Chk.find(D.reqs, a.id).by !== v) Chk.no('Only the person who asked can accept.'); const r = Act.answer(D, v, a, 'suggested', 'confirmed'); D.mails.push(['md', 'Confirmed: ' + r.title, P_(D, v) + ' accepted ' + When_(r) + '.']); return r.id; },
  withdraw(D, v, a) { const r = Chk.find(D.reqs, a.id); if (r.by !== v || !['pending', 'suggested'].includes(r.status)) Chk.no('This request was already answered.'); Db.del(D, 'reqs', r.id); return r.id; },
  cancel(D, v, a) {
    const e = Chk.find(D.events, a.id); if (e.google) Chk.no('This comes from Google Calendar. Change it there.'); if (e.by !== v && !(v === 'md' && e.who.includes('md'))) Chk.no('Only the MD or the person who booked can cancel this.');
    Db.del(D, 'events', e.id); if (e.rid && D.reqs.some(r => r.id === e.rid)) Db.del(D, 'reqs', e.rid); if (e.gid) D.offCal.push(e.gid);
    if (e.kind === 'work') e.who.filter(p => p !== v).forEach(p => D.mails.push([p, 'Cancelled: ' + e.title, When_({ date: e.date, s: e.s, dur: e.e - e.s }) + ' was cancelled by ' + P_(D, v) + '.'])); return e.id;
  },
  block(D, v, a) { Chk.md(v); const s = Chk.int(a.s, 0, 1439), e = Chk.int(a.e, 1, 1440); if (e <= s) Chk.no('The end must be after the start.'); return Db.put(D, 'events', { id: Chk.id(), date: Chk.date(a.date), s, e, title: Chk.text(a.title, 100, true), who: ['md'], kind: 'personal', by: 'md', auto: false, rid: '', gid: '' }).id; },
  /* ---- your own picture: a doodle, a drawn person or a photo. The MD can change anyone's ---- */
  avatar(D, v, a) {
    if (a.id && a.id !== v) Chk.md(v);
    const u = Chk.find(D.users, a.id || v), x = a.dood || {}, was = u.dood || {}, l = x.a || {}, d = { s: Chk.int(x.s, 0, 5), c: Chk.int(x.c, 0, 5), m: Chk.one(x.m, FACES), k: Chk.one(x.k, ['doodle', 'person', 'photo']) };
    if (x.a) { d.a = {}; for (const k of Object.keys(LOOK)) d.a[k] = Chk.one(l[k], LOOK[k]); for (const k of Object.keys(TINTS)) d.a[k] = Chk.int(l[k], 0, TINTS[k] - 1); } else if (was.a) d.a = was.a;
    if (d.k === 'person' && !d.a) Chk.no('Choose how the person looks.');
    if (a.pic) {
      if (typeof a.pic !== 'string' || a.pic.length > 30000 || !/^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+\/]+={0,2}$/.test(a.pic)) Chk.no('That photo cannot be used. Try another one.');
      u.pic = a.pic; d.p = D.ts.toString(36);
    } else if (d.k === 'photo') { if (!u.pic || !was.p) Chk.no('Choose a photo first.'); d.p = was.p; } else u.pic = ''; /* a photo that is not used is not kept */
    u.dood = d; Db.put(D, 'users', u); return u.id;
  },
  /* ---- settings (MD only) ---- */
  ruleSave(D, v, a) {
    Chk.md(v); const old = a.id ? Chk.find(D.rules, a.id) : null, x = a.rule || {}, s = Chk.int(x.s, 0, 1439), e = Chk.int(x.e, 1, 1440), days = [...new Set(Array.isArray(x.days) ? x.days : [])].map(d => Chk.int(d, 0, 6));
    if (e <= s || !days.length) Chk.no('Pick at least one day, and an end after the start.');
    return Db.put(D, 'rules', { id: old ? old.id : Chk.id(), label: Chk.text(x.label, 60, true), kind: old && old.kind === 'office' ? 'office' : Chk.one(x.kind, ['block', 'walk']), days, s, e }).id;
  },
  ruleDel(D, v, a) { Chk.md(v); if (Chk.find(D.rules, a.id).kind === 'office') Chk.no('Office hours cannot be deleted.'); Db.del(D, 'rules', a.id); return a.id; },
  setting(D, v, a) { Chk.md(v); Db.set(D, Chk.one(a.k, Object.keys(SETTINGS)), Chk.one(Number(a.v), { buffer: [0, 15, 30], cap: [0, 1, 2, 3, 5], mail: [0, 1], gcal: [0, 1] }[a.k])); if (a.k === 'gcal') Cal.clear(); return a.k; },
  inst(D, v, a) { Chk.md(v); if (a.id === 'md') Chk.no('That choice is not available.'); const u = Chk.find(D.users, a.id); u.inst = Chk.one(Number(a.v), [0, 15, 30, 60, 999]); Db.put(D, 'users', u); return u.id; },
  userSave(D, v, a) {
    Chk.md(v); const old = a.id ? Chk.find(D.users, a.id) : null, x = a.user || {}, d = x.dood || {}, md = !!old && old.id === 'md';
    const email = Chk.text(x.email, 120).toLowerCase(), name = Chk.text(x.name, 40).replace(/[<>&"]/g, '').trim(); if (!name) Chk.no('Please fill in the name.');
    if (email && !/^[^\s@,;<>]+@[^\s@,;<>]+\.[a-z]{2,}$/.test(email)) Chk.no('That email address is not valid.'); if (md && !email) Chk.no('The MD needs an email address to sign in.');
    if (md && email !== old.email && email !== a.confirm) Chk.no('Changing the MD email moves full access to that account. Type it twice to confirm.');
    if (D.users.some(u => u.id !== (old && old.id) && (u.name.toLowerCase() === name.toLowerCase() || (email && u.email === email)))) Chk.no('Someone with this name or email is already on the list.');
    const role = md ? 'md' : Chk.one(x.role, ROLES.slice(1));
    const u = { id: old ? old.id : Chk.id(), name, email, role, co: md ? 'all' : Chk.one(x.co, COS.concat('all')), on: md || !!x.on, fam: role === 'owner' && !!x.fam, inst: md ? 999 : Chk.one(Number(x.inst), [0, 15, 30, 60, 999]), dood: old ? old.dood : { s: Chk.int(d.s, 0, 5), c: Chk.int(d.c, 0, 5), m: Chk.one(d.m, FACES) }, pic: old ? old.pic : '' };
    Db.put(D, 'users', u); Cal.clear(); return u.id;
  },
  userDel(D, v, a) {
    Chk.md(v); const u = Chk.find(D.users, a.id); if (u.id === 'md') Chk.no('The MD cannot be removed.');
    if (D.tasks.some(t => t.who === u.id) || D.projects.some(p => p.lead === u.id) || D.events.some(e => !e.google && e.who.includes(u.id)) || D.reqs.some(r => r.who.includes(u.id))) Chk.no('This person still has tasks, projects or meetings. Pause them instead.');
    Db.del(D, 'users', u.id); return u.id;
  }
};
/* these can wait on a device until there is internet */
const OFFLINE = ['taskSave', 'taskStatus', 'taskSub', 'taskDates', 'taskDel', 'taskUndo'];
/* the only names the app may call; helpers inside Act are not on it */
const ALLOWED = ['taskSave', 'taskStatus', 'taskSub', 'taskDates', 'taskDel', 'taskUndo', 'projectSave', 'book', 'approve', 'decline', 'suggest', 'accept', 'withdraw', 'cancel', 'block', 'ruleSave', 'ruleDel', 'setting', 'inst', 'avatar', 'userSave', 'userDel'];
const P_ = (D, v) => (Eng.user(D, v) || { name: 'Someone' }).name;
const Hm_ = m => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
const When_ = r => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][Eng.dow(r.date)] + ' ' + r.date + ', ' + Hm_(r.s) + ' to ' + Hm_(r.s + r.dur);

/* avatar.js: draws a person from parts. Own artwork, made for Domatrix. The build puts it into app.js.
   The names of the parts are in LOOK (src/Actions.gs), which the server checks.
   Canvas 120 x 120. Head: centre 60,50, x 40 to 80, y 27 to 75. Shoulders: from y 84 to the bottom edge.
   Order from back to front: background, back hair, clothes, neck and head, face, beard, front hair, glasses, hat, pet. */
const SKIN = ['#FFE3CF', '#F9CFAE', '#E8B189', '#C98B60', '#98613F', '#69412B'],
  HAIRC = ['#1F1B1A', '#4A2E20', '#8A5A33', '#F2C230', '#E8763C', '#9A9A9A', '#F4F1EA', '#FF9DBB', '#6FA8FF', '#D499E8', '#2FBF5B', '#1F6BFF', '#FFE600', '#B4F000', '#FF3B4E', '#8A3FFC', 'rainbow', 'galaxy'],
  WEARC = ['#1A1A1A', '#FFFFFF', '#8DB4FF', '#D499E8', '#E2FF38', '#FFB693', '#7FE0A8', '#FF8F8F', '#F2C230', '#24407A', '#2FBF5B', '#1F6BFF', '#FFE600', '#FF7A1A', '#FF3B4E', '#8A3FFC', 'rainbow', 'galaxy'],
  BACKC = ['#F4E6FF', '#E3EDFF', '#FFE3D6', '#EEFF9A', '#D9F6E5', '#FAF0D2', '#D499E8', '#8DB4FF', '#FFB693', '#7FE0A8', '#FFE600', 'rainbow', 'galaxy'];
/* colours that are a blend. New colours go at the end of a list: saved pictures keep the place of theirs. */
const BLEND = { rainbow: ['#FF5A5F', '#FF9F1C', '#FFE600', '#2FBF5B', '#1F9BFF', '#A45CFF'], galaxy: ['#2B1B6B', '#7A3FF2', '#FF6FC8', '#5CE1FF'] };
const Avatar = (() => {
  const p = (d, f = 'none', x = '') => `<path d="${d}" fill="${f}" ${x}/>`, c = (x, y, r, f, z = '') => `<circle cx="${x}" cy="${y}" r="${r}" fill="${f}" ${z}/>`, K = '#1A1A1A', NS = 'stroke="none"', thin = 'stroke-width="2"';
  /* a blend needs its own id in every picture, because a hidden picture would take the colours of the others with it */
  let count = 0;
  const blend = (f, box, defs) => { if (!BLEND[f]) return f; const id = 'bl' + (++count), l = BLEND[f]; defs.push(`<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${box[0]}" y1="${box[1]}" x2="${box[2]}" y2="${box[3]}">${l.map((k, i) => `<stop offset="${(i / (l.length - 1)).toFixed(2)}" stop-color="${k}"/>`).join('')}</linearGradient>`); return `url(#${id})`; };
  const dark = f => ['#1A1A1A', '#24407A', '#1F1B1A'].includes(f), on = f => dark(f) ? 'stroke="#fff"' : '';
  const BODY = 'M14 122C14 100 26 90 46 86Q60 96 74 86C94 90 106 100 106 122Z', ARMS = 'M30 122V108M90 122V108';
  const neck = s => p('M51 68V86Q60 95 69 86V68Z', s);
  /* clothes: drawn over the neck, so collars sit in front */
  const TOP = {
    tee: f => p(BODY, f) + p(ARMS, 'none', on(f)),
    stripes: f => p(BODY, '#fff') + p('M21 101Q60 111 99 101M16 111Q60 121 104 111', 'none', `stroke="${f === '#FFFFFF' ? K : f}" stroke-width="5"`) + p(BODY) + p(ARMS),
    shirt: f => p(BODY, f) + p('M60 94V122', 'none', on(f)) + p('M46 85L42 96L55 100L60 93L65 100L78 96L74 85L60 94Z', dark(f) ? '#fff' : f) + c(63.500, 106, 1.400, dark(f) ? '#fff' : K, NS) + c(63.500, 114, 1.400, dark(f) ? '#fff' : K, NS) + p(ARMS, 'none', on(f)),
    polo: f => p(BODY, f) + p('M60 94V108', 'none', on(f)) + p('M46 85L44 95L56 98L60 93L64 98L76 95L74 85L60 94Z', '#fff') + p(ARMS, 'none', on(f)),
    suit: f => p(BODY, '#fff') + p('M57 95H63L62 100L65 116L60 121L55 116L58 100Z', '#D499E8', thin) + p('M46 86C26 90 14 100 14 122H57L44 98Z', f) + p('M74 86C94 90 106 100 106 122H63L76 98Z', f) + p('M46 87L38 98L46 101L42 106L57 121M74 87L82 98L74 101L78 106L63 121', 'none', on(f)),
    hoodie: f => p('M36 92Q34 74 60 76Q86 74 84 92Q60 106 36 92Z', f) + p(BODY, f) + p('M44 87Q60 106 76 87', 'none', on(f)) + p('M53 99V111M67 99V111', 'none', on(f)) + p(ARMS, 'none', on(f)),
    vneck: (f, s) => p(BODY, f) + p('M46 86L60 106L74 86Q60 96 46 86Z', s) + p('M43 88L60 111L77 88', 'none', on(f)) + p(ARMS, 'none', on(f)),
    dress: (f, s) => p(BODY, s) + p('M41 122L37 106Q40 102 40 90M79 122L83 106Q80 102 80 90', 'none') + p('M36 122L36 105Q48 98 60 106Q72 98 84 105L84 122Z', f) + p('M41 103V88M79 103V88', 'none', `stroke="${f === '#FFFFFF' ? K : f}" stroke-width="5"`) + p('M37 115Q60 121 83 115', 'none', on(f)),
    collar: (f, s) => p(BODY, f) + p('M46 85Q36 90 40 100Q54 104 60 94Q66 104 80 100Q84 90 74 85Q60 96 46 85Z', '#fff') + p(ARMS, 'none', on(f)),
    resort: f => p(BODY, f) + [[28, 104], [44, 112], [79, 107], [95, 115], [66, 117]].map(([x, y]) => [0, 72, 144, 216, 288].map(a => `<ellipse cx="${x}" cy="${y - 3.600}" rx="2.200" ry="3" fill="${f === '#FFFFFF' ? '#FF8F8F' : '#fff'}" stroke="none" transform="rotate(${a} ${x} ${y})"/>`).join('') + c(x, y, 1.500, '#F2C230', NS)).join('') + p('M60 94V122', 'none', on(f)) + p('M46 85L40 97L57 101L60 94L63 101L80 97L74 85L60 94Z', f, on(f)) + p(BODY),
    vest: f => p(BODY, f) + p('M44 87L46 122H20Q18 104 30 92ZM76 87L74 122H100Q102 104 90 92Z', '#FF8A3C') + p('M22 108H45M75 108H98', 'none', 'stroke="#F6F3C0" stroke-width="5"') + p('M44 87L46 122M76 87L74 122'),
    chef: () => p(BODY, '#fff') + p('M47 86L52 98L60 94L68 98L73 86Q60 95 47 86Z', '#fff') + p('M52 98L49 122M68 98L71 122', 'none', thin) + [[56, 106], [64, 106], [56, 115], [64, 115]].map(([x, y]) => c(x, y, 1.600, K, NS)).join('') + p(ARMS),
    apron: f => p(BODY, '#fff') + p('M44 100H76V122H44Z', f) + p('M46 100L45 87M74 100L75 87') + p('M52 110H68V118H52Z', f, `${thin} ${on(f)}`) + p(ARMS)
  };
  /* hair: [back, front] */
  const cap0 = 'M38 50C34 22 86 22 82 50';
  const HAIR = {
    none: () => ['', ''],
    buzz: f => ['', p('M40 45C38 21 82 21 80 45Q76 35 60 35Q44 35 40 45Z', f)],
    short: f => ['', p('M39 50C31 20 60 18 66 23C84 22 86 38 81 50Q79 42 76 38Q58 42 49 35Q42 40 39 50Z', f)],
    side: f => ['', p('M39 50C30 24 50 17 64 20C84 20 87 36 81 50Q80 41 75 37Q56 38 46 30Q50 38 43 41Q40 44 39 50Z', f) + p('M58 25Q68 26 74 32', 'none', `${thin} ${on(f)}`)],
    spiky: f => ['', p('M39 49L34 36L42 36L39 24L50 28L54 16L62 26L72 17L73 28L84 26L80 36L87 39L81 49Q78 40 72 38L66 41L61 36L54 41L49 36Q42 40 39 49Z', f)],
    curly: f => ['', p('M40 50Q31 48 34 40Q28 32 37 28Q38 18 49 20Q56 12 65 18Q76 14 80 24Q91 28 86 38Q90 47 80 50Q80 42 74 41Q68 43 65 38Q60 43 55 38Q50 43 46 40Q41 43 40 50Z', f) + p('M48 28Q52 24 55 29M66 27Q71 24 73 30', 'none', `${thin} ${on(f)}`)],
    afro: f => [c(60, 42, 32, f), p('M41 46Q44 34 60 34Q76 34 79 46Q82 26 60 25Q38 26 41 46Z', f, NS)],
    fringe: f => ['', p('M37 60C30 18 90 18 83 60L78 56L79 43Q70 45 66 42Q60 45 55 42Q48 45 41 43L42 56Z', f) + p('M55 42L56 34M66 42L65 35', 'none', `${thin} ${on(f)}`)],
    bob: f => [p('M33 72C28 14 92 14 87 72Q80 77 74 72H46Q40 77 33 72Z', f), p('M40 49C38 22 82 22 80 49Q74 44 69 34Q56 45 40 49Z', f)],
    long: f => [p('M31 98C26 60 28 18 60 18C92 18 94 60 89 98Q80 102 74 94H46Q40 102 31 98Z', f), p('M40 52C36 24 57 24 60 27C63 24 84 24 80 52Q77 40 60 29Q43 40 40 52Z', f)],
    wavy: f => [p('M36 96Q24 92 31 82Q23 74 31 66Q24 56 31 48C30 10 90 10 89 48Q96 56 89 66Q97 74 89 82Q96 92 84 96Q76 98 74 90H46Q44 98 36 96Z', f), p('M40 50C38 24 82 22 80 50Q78 38 66 32Q58 42 40 50Z', f)],
    ponytail: f => [p('M76 34Q100 30 98 58Q97 76 86 84Q88 66 80 54Z', f), p('M39 50C34 20 86 18 81 50Q78 39 68 33Q56 42 45 40Q41 43 39 50Z', f)],
    bun: f => [c(60, 17, 10, f), p('M39 50C34 20 86 20 81 50Q77 36 60 34Q43 36 39 50Z', f)],
    pigtails: f => [p('M38 48Q20 48 22 68Q22 82 31 88Q38 74 40 58ZM82 48Q100 48 98 68Q98 82 89 88Q82 74 80 58Z', f), p('M39 52C34 20 86 20 81 52Q78 40 60 30Q42 40 39 52Z', f) + p('M60 30V22', 'none', `${thin} ${on(f)}`)],
    braid: f => ['', p('M39 52C34 20 86 20 81 54Q80 40 50 31Q44 42 39 52Z', f) + p('M79 58Q90 60 87 69Q93 75 88 81Q92 88 86 93L83 103L79 93Q73 88 78 81Q72 75 78 69Q74 62 79 58Z', f) + p('M78 69H87M78 81H88M79 93H86', 'none', on(f))],
    mohawk: f => ['', p('M50 41Q45 30 46 24L35 22L44 14L38 4L51 7L55 -2L61 5L69 -2L71 8L83 6L76 16L85 24L74 25Q75 33 70 41Q60 34 50 41Z', f) + p('M55 33Q52 22 54 13M60 32V11M65 33Q69 22 67 13', 'none', `${thin} ${on(f)}`)],
    spikes: f => ['', p('M39 50L24 48L35 39L17 30L36 29L25 11L44 21L45 2L56 17L64 0L69 18L84 5L80 23L99 16L86 32L103 36L85 41L95 50L81 50Q78 40 71 38L65 42L60 36L54 42L49 37Q42 40 39 50Z', f)],
    flame: f => ['', p('M39 50C28 40 32 26 38 20Q38 27 43 28C40 14 50 12 52 2Q60 8 59 17Q66 14 66 5C78 12 72 20 76 26Q80 23 80 16C90 28 88 42 81 50Q79 41 73 37Q66 42 60 36Q53 43 47 38Q41 42 39 50Z', f) + p('M52 30Q49 22 55 17M67 30Q72 25 68 19', 'none', `${thin} ${on(f)}`)],
    troll: f => ['', p('M41 44C36 32 44 26 40 14Q46 18 49 12Q50 5 57 1Q60 6 65 1Q68 8 72 11Q75 17 81 13C76 26 84 32 79 44Q72 35 60 35Q48 35 41 44Z', f) + p('M49 32Q52 22 50 16M60 32V10M71 32Q68 22 71 16', 'none', `${thin} ${on(f)}`)],
    quiff: f => ['', p('M39 50C35 42 36 34 38 30C28 16 44 4 62 7C80 2 97 12 88 26Q86 32 82 33Q84 42 81 50Q79 40 74 36Q60 40 46 35Q41 42 39 50Z', f) + p('M44 26Q54 12 74 15Q83 17 79 23Q74 27 71 22M48 31Q58 22 68 26', 'none', `${thin} ${on(f)}`)],
    spacebuns: f => [c(38, 22, 11, f) + c(82, 22, 11, f), p('M39 52C34 20 86 20 81 52Q78 38 60 29Q42 38 39 52Z', f) + p('M60 29V22', 'none', `${thin} ${on(f)}`) + p('M33 23Q35 16 41 18M87 23Q85 16 79 18', 'none', `${thin} ${on(f)}`)],
    dreads: f => { const rope = d => p(d, 'none', 'stroke-width="10"') + p(d, 'none', `stroke="${f}" stroke-width="5"`) + p(d, 'none', `stroke="${dark(f) ? '#777' : K}" stroke-width="5" stroke-dasharray="1.500 6" stroke-linecap="butt"`); return [['M48 28Q26 40 28 84', 'M50 28Q34 44 37 94', 'M72 28Q94 40 92 84', 'M70 28Q86 44 83 94'].map(rope).join(''), p('M40 48C36 20 84 20 80 48Q74 35 60 35Q46 35 40 48Z', f) + ['M60 27Q46 28 41 44', 'M60 27Q74 28 79 44', 'M60 25Q54 28 52 37', 'M60 25Q67 28 69 37'].map(rope).join('')]; },
    sprout: f => ['', p('M39 50C34 20 86 20 81 50Q77 36 60 34Q43 36 39 50Z', f) + p('M60 27Q61 20 60 14') + p('M60 15Q56 1 38 5Q42 20 60 15Z', f) + p('M60 15Q64 1 82 5Q78 20 60 15Z', f) + p('M55 12Q50 9 46 9M65 12Q70 9 74 9', 'none', `${thin} ${on(f)}`)]
  };
  /* with a hat that covers the head only the sides of the hair show */
  const sides = f => p('M39 54Q37 44 41 38H45Q42 46 42 54ZM81 54Q83 44 79 38H75Q78 46 78 54Z', f);
  const eyes = c(52, 51, 2.100, K, NS) + c(68, 51, 2.100, K, NS), nose = p('M60 53Q58 58 61 58.500', 'none', thin);
  const FACE = {
    smile: eyes + nose + p('M53 63Q60 69 67 63'), laugh: p('M49 52Q52 48 55 52M65 52Q68 48 71 52') + nose + p('M52 62H68Q66 71 60 71Q54 71 52 62Z', '#fff', thin), wink: c(52, 51, 2.100, K, NS) + p('M65 51H71') + nose + p('M53 63Q60 69 67 63'),
    calm: p('M49 51Q52 54 55 51M65 51Q68 54 71 51') + nose + p('M55 64H65'), wow: eyes + nose + `<ellipse cx="60" cy="65" rx="3.500" ry="4" fill="${K}" stroke="none"/>`, smirk: eyes + p('M48 45L55 46M65 44L72 45', 'none', thin) + nose + p('M55 65Q62 66 67 61')
  };
  const EXTRA = { none: '', blush: c(47, 59, 3.600, '#FF9C8F', NS + ' opacity=".7"') + c(73, 59, 3.600, '#FF9C8F', NS + ' opacity=".7"'), freckles: [[46, 57], [49, 60], [45, 61], [74, 57], [71, 60], [75, 61]].map(([x, y]) => c(x, y, 1, '#A85B3A', NS)).join(''), earrings: c(38, 62, 2.800, '#F2C230', thin) + c(82, 62, 2.800, '#F2C230', thin) };
  const BEARD = {
    none: () => '', stubble: () => [[48, 66], [52, 70], [57, 72.500], [63, 72.500], [68, 70], [72, 66], [46, 62], [74, 62]].map(([x, y]) => c(x, y, .9, K, NS)).join(''), moustache: f => p('M60 60Q52 57 50 64Q56 65 60 62Q64 65 70 64Q68 57 60 60Z', f, thin),
    goatee: f => p('M54 69Q60 67 66 69Q66 78 60 79Q54 78 54 69Z', f, thin), full: f => p('M40 53Q43 60 50 60Q60 56 70 60Q77 60 80 53Q82 80 60 81Q38 80 40 53ZM53 64Q60 69 67 64Q60 61 53 64Z', f, thin + ' fill-rule="evenodd"')
  };
  const GLASSES = { none: '', round: c(51, 51, 7, '#ffffff66', thin) + c(69, 51, 7, '#ffffff66', thin) + p('M58 50Q60 48 62 50M44 50L40 48M76 50L80 48', 'none', thin), square: p('M43 45H58V55Q51 59 44 55ZM62 45H77L76 55Q69 59 62 55Z', '#ffffff66', thin) + p('M58 48H62', 'none', thin), sun: p('M42 45H59V51Q57 59 50 58Q43 58 42 45ZM61 45H78Q77 58 70 58Q63 59 61 51Z', K, thin) + p('M46 48L50 53M65 48L69 53', 'none', 'stroke="#fff" stroke-width="1.6"') };
  const HAT = {
    none: () => '', cap: f => p('M39 40C38 14 82 14 81 40Q60 33 39 40Z', f) + p('M41 39Q62 31 84 38Q98 40 98 46Q78 41 60 43Q46 44 41 39Z', f) + c(60, 20, 2, K, NS), beanie: f => c(60, 14, 5.500, '#fff') + p('M39 40C36 12 84 12 81 40Z', f) + p('M37 34H83V43H37Z', '#fff') + p('M46 34V43M55 34V43M65 34V43M74 34V43', 'none', thin),
    sunhat: f => p('M43 34C44 12 76 12 77 34Z', '#F6DFA0') + p('M42 28H78V35H42Z', f, thin) + p('M22 40Q60 26 98 40Q92 46 60 40Q28 46 22 40Z', '#F6DFA0'), helmet: f => p('M39 38C38 10 82 10 81 38Z', f) + p('M54 17Q60 13 66 17V36H54Z', f) + p('M34 38Q60 31 86 38V43Q60 37 34 43Z', f), chef: () => p('M44 38V28Q32 26 36 16Q42 8 50 12Q60 2 70 12Q78 8 84 16Q88 26 76 28V38Q60 33 44 38Z', '#fff') + p('M44 31Q60 26 76 31', 'none', thin),
    scarf: f => p('M36 48C34 14 86 14 84 48Q86 66 80 78Q92 84 90 96Q60 108 30 96Q28 84 40 78Q34 66 36 48ZM43 50Q43 74 60 77Q77 74 77 50Q76 33 60 33Q44 33 43 50Z', f, 'fill-rule="evenodd"') + p('M44 80Q60 92 78 82', 'none', `${thin} ${on(f)}`),
    band: f => p('M40 41C40 20 80 20 80 41', 'none', `stroke="${K}" stroke-width="9"`) + p('M40 41C40 20 80 20 80 41', 'none', `stroke="${f}" stroke-width="4"`), flower: f => [0, 72, 144, 216, 288].map(a => `<ellipse cx="78" cy="28" rx="4.500" ry="5.500" fill="${f}" stroke-width="2" transform="rotate(${a} 78 34)"/>`).join('') + c(78, 34, 3.200, '#F2C230', thin), party: f => p('M46 28L62 1L74 28Q60 22 46 28Z', f) + p('M53 17L69 16M50 23L72 23', 'none', `${thin} ${on(f)}`) + c(62, 3, 3.500, '#F2C230', thin), crown: () => p('M43 30L40 10L51 19L60 6L69 19L80 10L77 30Q60 24 43 30Z', '#F2C230') + c(60, 21, 2.200, '#FF8F8F', thin)
  };
  const COVER = ['cap', 'beanie', 'sunhat', 'helmet', 'chef'];
  const pt = (x, y) => c(x, y, 1.500, K, NS), pf = (x, y) => p(`M${x - 3} ${y}Q${x - 1.500} ${y + 2} ${x} ${y}Q${x + 1.500} ${y + 2} ${x + 3} ${y}`, 'none', 'stroke-width="1.8"');
  const PET = {
    none: '', cat: p('M84 119Q80 106 85 100L83 87L92 93H100L109 87L107 100Q112 106 108 119Z', '#F7B267') + pt(91, 101) + pt(101, 101) + pf(96, 105) + p('M80 103L86 104M112 103L106 104', 'none', 'stroke-width="1.6"'), dog: p('M85 119Q82 92 96 92Q110 92 107 119Z', '#fff') + p('M86 95Q76 94 78 110Q85 112 87 101ZM106 95Q116 94 114 110Q107 112 105 101Z', '#8A5A33') + pt(92, 102) + pt(100, 102) + `<ellipse cx="96" cy="107" rx="2.600" ry="2" fill="${K}" stroke="none"/>` + pf(96, 110),
    rabbit: p('M88 98Q80 74 88 74Q94 76 94 95H98Q98 76 104 74Q112 74 104 98Q112 104 107 119H85Q80 104 88 98Z', '#fff') + pt(91, 105) + pt(101, 105) + pf(96, 109), bird: p('M80 113Q78 95 93 95Q107 95 107 110L113 118Q86 124 80 113Z', '#8DB4FF') + p('M81 104L74 107L81 110Z', '#F2C230', thin) + pt(88, 104) + p('M94 108Q100 114 105 107', 'none', thin), turtle: p('M78 112Q74 104 80 102Q86 102 86 110Z', '#7FE0A8') + p('M82 117Q83 99 97 99Q111 99 113 117Z', '#4FB37B') + p('M92 117L94 107H101L104 117M94 107L91 102M101 107L104 102', 'none', 'stroke-width="1.8"') + pt(80, 107),
    elephant: p('M86 119Q82 94 96 94Q110 94 107 119Z', '#B9C4D6') + p('M87 98Q74 92 75 105Q77 114 87 110ZM105 98Q118 92 117 105Q115 114 105 110Z', '#B9C4D6') + p('M93 106Q92 116 97 117Q101 116 99 113', '#B9C4D6', thin) + pt(91, 103) + pt(101, 103), monkey: c(84, 104, 4.500, '#F9CFAE', thin) + c(108, 104, 4.500, '#F9CFAE', thin) + p('M85 119Q82 92 96 92Q110 92 107 119Z', '#8A5A33') + p('M88 103Q90 98 96 101Q102 98 104 103Q106 113 96 114Q86 113 88 103Z', '#F9CFAE', thin) + pt(92, 104) + pt(100, 104) + pf(96, 108), fish: p('M82 107Q90 95 104 105L113 98V116L104 109Q90 119 82 107Z', '#FF8A3C') + p('M92 100Q95 107 92 114', 'none', 'stroke="#fff" stroke-width="3"') + pt(87, 106),
    dragon: p('M104 100Q112 84 118 88Q114 94 117 98Q111 98 110 108Z', '#FF8F8F', thin) + p('M86 119Q80 104 86 98Q76 96 78 88Q84 84 90 85L91 77L97 84L102 77L104 88Q108 96 104 102Q111 110 107 119Z', '#4FD37A') + p('M91 119Q89 110 96 108Q103 110 101 119Z', '#EEFF9A', thin) + pt(94, 91) + pt(81.500, 90) + p('M82 95Q88 97 92 95', 'none', 'stroke-width="1.8"') + p('M104 91L109 89L106 95L110 97L105 100', '#FF8F8F', 'stroke-width="1.8"'),
    unicorn: p('M90 82L86 66L97 79Z', '#F2C230', thin) + p('M99 82Q113 78 113 92Q118 98 113 104Q117 112 112 119H98Z', '#D499E8') + p('M106 84Q111 92 107 100Q111 108 107 118', 'none', 'stroke="#8DB4FF" stroke-width="4"') + p('M88 119Q92 110 88 106Q79 110 76 104Q76 98 84 92Q86 82 95 81L101 74L103 84Q108 98 105 119Z', '#fff') + pt(91, 92) + pt(80, 103) + c(94, 98, 2.200, '#FF9DBB', NS),
    phoenix: p('M100 106Q112 96 111 82Q119 92 116 102Q120 104 118 110Q112 118 100 116Z', '#F2C230') + p('M80 113Q80 98 84 94Q82 84 86 78Q88 82 91 76Q93 82 98 79Q96 85 99 91Q108 98 104 112Q96 121 84 118Z', '#FF6A3C') + p('M82 92L73 95L82 99Z', '#F2C230', thin) + pt(88, 92) + p('M90 104Q96 114 106 102Q108 114 96 115Q90 113 90 104Z', '#F2C230', thin),
    ninetails: [-58, -34, -10, 14, 38, 62].map(r => `<g transform="rotate(${r} 97 112)">` + p('M97 112Q88 94 97 80Q106 94 97 112Z', '#FFF3DC') + p('M92.500 89Q93 85 97 80Q101 85 101.500 89Q97 92 92.500 89Z', '#FF9F5A', thin) + '</g>').join('') + p('M86 119L84 95L92 100H102L110 95L108 119Z', '#FF9F5A') + p('M87 109Q92 107 97 113Q102 107 107 109Q105 118 97 118Q89 118 87 109Z', '#fff', NS) + pt(92, 107) + pt(102, 107) + pf(97, 112) + c(97, 102, 1.500, '#8A3FFC', NS),
    kraken: p('M80 119Q74 112 79 107Q84 108 84 112Q86 106 86 102C78 82 112 82 107 102Q107 107 109 112Q110 107 114 107Q119 112 113 119Z', '#8A6BFF') + p('M88 119Q91 115 90 110M97 119V112M106 119Q102 115 103 110', 'none', thin) + c(92, 99, 3.200, '#fff', thin) + c(102, 99, 3.200, '#fff', thin) + c(92, 99, 1.200, K, NS) + c(102, 99, 1.200, K, NS) + pf(97, 105),
    serpent: p('M100 121Q100 106 108 106Q116 106 116 121Z', '#2EC4B6') + p('M84 121Q87 108 85 102Q76 103 75 97Q77 88 87 88Q98 88 97 100Q95 110 97 121Z', '#2EC4B6') + p('M87 88L85 79L91 84L95 78L96 86L102 86L98 93', '#E2FF38', thin) + pt(84, 95) + p('M78 99Q82 101 86 99', 'none', 'stroke-width="1.8"') + p('M90 110H96M90 116H96', 'none', 'stroke="#E2FF38" stroke-width="2.500"') + p('M74 119Q79 115 84 119Q89 123 94 119Q99 115 104 119Q109 123 118 118V124H74Z', '#8DB4FF', thin),
    yeti: p('M84 119L80 114L83 109L79 103L84 99Q83 92 88 88L87 82L93 85L97 81L101 85L107 82L106 88Q111 92 110 99L115 103L111 109L114 114L110 119Z', '#fff') + p('M88 99Q90 93 97 95Q104 93 106 99Q107 108 97 109Q87 108 88 99Z', '#9FD8FF', thin) + pt(93, 100) + pt(101, 100) + p('M93 104Q97 108 101 104', 'none', 'stroke-width="1.8"') + p('M88 89Q82 88 82 80M106 89Q112 88 112 80', 'none', 'stroke="#8DB4FF" stroke-width="4"'),
    ghost: p('M82 118C80 80 114 80 112 118Q108 121 105 116Q101 121 97 116Q93 121 89 116Q86 121 82 118Z', '#fff') + pt(92, 100) + pt(102, 100) + `<ellipse cx="97" cy="107" rx="2.200" ry="2.800" fill="${K}" stroke="none"/>` + c(88, 105, 2, '#FF9DBB', NS) + c(106, 105, 2, '#FF9DBB', NS)
  };
  /* small sizes show only the head */
  const draw = (a, z = 44) => {
    const defs = [], s = SKIN[a.skin] || SKIN[1], hc = blend(HAIRC[a.hairc] || HAIRC[0], [32, 10, 88, 60], defs), w = blend(WEARC[a.wearc] || WEARC[2], [16, 90, 104, 118], defs), ht = blend(WEARC[a.hatc] || WEARC[3], [36, 20, 84, 40], defs), bg = blend(BACKC[a.back] || BACKC[0], [0, 0, 120, 120], defs), scarf = a.hat === 'scarf', cover = COVER.includes(a.hat);
    const [back, front] = scarf ? ['', ''] : (HAIR[a.hair] || HAIR.none)(hc), top = (TOP[a.wear] || TOP.tee), near = z < 40;
    return `<svg class="dd face" width="${z}" height="${z}" viewBox="${near ? '20 6 80 80' : '0 0 120 120'}" aria-hidden="true">${defs.length ? `<defs>${defs.join('')}</defs>` : ''}<rect width="120" height="120" fill="${bg}"/><g stroke="${K}" stroke-width="${near ? 3.600 : 3}" stroke-linecap="round" stroke-linejoin="round">`
      + (cover && ['bun', 'spacebuns'].includes(a.hair) ? '' : back) + (a.wear === 'hoodie' ? '' : neck(s)) + top(w, s) + (a.wear === 'hoodie' ? '' : p('M51 74V86Q60 95 69 86V74Z', s, NS) + p('M51 70V86M69 70V86')) + (a.wear === 'hoodie' ? p('M52 70V88Q60 95 68 88V70Z', s) : '')
      + (scarf ? '' : c(39.500, 53, 4.500, s) + c(80.500, 53, 4.500, s)) + p('M40 47C40 20 80 20 80 47Q80 75 60 76Q40 75 40 47Z', s) + (EXTRA[a.extra] || '') + (BEARD[a.beard] || BEARD.none)(hc) + (FACE[a.face] || FACE.smile)
      + (cover ? (a.hair === 'none' || !a.hair ? '' : sides(hc)) : front) + (HAT[a.hat] || HAT.none)(ht) + (GLASSES[a.glasses] || '') + (near ? '' : PET[a.pet] || '') + '</g></svg>';
  };
  return { draw, parts: { hair: HAIR, wear: TOP, face: FACE, extra: EXTRA, beard: BEARD, glasses: GLASSES, hat: HAT, pet: PET } };
})();

const Db={put(D,k,o){const l=D[k],i=l.findIndex(x=>x.id===o.id);if(i<0)l.push(o);else l[i]=o;return o},del(D,k,id){D[k]=D[k].filter(x=>x.id!==id)}},Utilities={getUuid:()=>crypto.randomUUID()};
/* ---------- helpers ---------- */
const $=i=>document.getElementById(i),h=s=>String(s??'').replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';');
const iso=d=>d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');
const D=s=>new Date(s+'T00:00'),add=(s,n)=>Eng.add(s,n),dow=s=>Eng.dow(s);
const T=m=>String(m/60|0).padStart(2,'0')+':'+String(m%60).padStart(2,'0'),M=t=>{const[a,b]=t.split(':');return a*60+ +b};
const fd=(s,o={weekday:'short',day:'numeric',month:'short'})=>D(s).toLocaleDateString('en-GB',o);
const DN=['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
const RO={md:'Managing Director',owner:'Co-owner',hr:'HR',pm:'Project manager',con:'Construction',res:'Reservations',staff:'Team member',guest:'Sister-company guest'};
const RS={md:'Everything, all companies',owner:'All projects, all companies',hr:'Projects of their company and shared ones',pm:'Projects of their company and shared ones, plus site walk times',con:'Projects of their company and shared ones, plus site walk times',res:'Projects of their company and shared ones',staff:'Projects of their company and shared ones',guest:'Shared projects only'};
let P={};const user=i=>S.users.find(u=>u.id===i),role=i=>user(i)?.role,active=()=>S.users.filter(u=>u.on).map(u=>u.id);
const people=()=>{P=Object.fromEntries(S.users.map(u=>[u.id,[u.name,RO[u.role]]]))};
/* our own doodle characters: body shape, colour, mood */
const DC=['#D499E8','#E2FF38','#8DB4FF','#FFB693','#7FE0A8','#FF8F8F'],
DB=['M33 11c3-1 5-4 8-8 1 5 4 8 8 11 6 4 9 11 9 19 0 15-11 25-26 25S6 48 6 33c0-13 11-22 27-22z',
'M9 53V31C9 17 19 9 33 9c8 0 14-1 21-5-1 6-1 9 0 13 2 5 2 9 2 14v22c0 3-2 5-5 5H14c-3 0-5-2-5-5z',
'M31 10c14 0 21 7 23 17l8 3c-2 3-4 5-7 7-2 13-11 21-24 21C17 58 7 48 7 34S17 10 31 10z',
'M12 57c-3 0-5-2-4-6l3-20c1-7 3-11 4-17l7 5 5-13 7 9 9-8 3 12 9-2-3 12c2 8 2 15 3 23 0 3-2 5-5 5z',
'M32 13c4 0 8 1 12 3 0-8 5-13 11-12 7 1 8 10 3 14-2 2-4 3-6 3 4 5 6 9 6 15 0 14-11 22-26 22S7 49 7 36 17 13 32 13z',
'M10 53c0-6-1-9-1-14-5-1-7-5-5-9 1-3 4-4 7-3 3-11 11-17 22-17 5 0 8-3 12-6 1 5 2 8 5 11 3 4 4 7 4 11 5-1 8 1 8 5s-3 7-8 7v15c0 3-2 5-5 5H15c-3 0-5-2-5-5z'],
DF={happy:'<path d="M22 28v2M41 28v2"/><path d="M23 38c4 7 14 7 18 0"/>',
laugh:'<path d="M18 28c2-4 6-4 8 0M37 28c2-4 6-4 8 0"/><path d="M22 36h20c0 14-20 14-20 0z" fill="#1A1A1A"/>',
wink:'<path d="M22 27v3M37 29c2-3 6-3 8-1"/><path d="M24 38c5 5 11 5 16-1"/>',
think:'<path d="M23 28v2M42 28v2M37 22l8-2"/><path d="M27 41h11"/>',
wow:'<path d="M22 26v2M42 26v2M18 20l6-2M40 18l6 2"/><ellipse cx="32" cy="41" rx="5" ry="7" fill="#1A1A1A"/>',
worry:'<path d="M18 25l7-3M46 25l-7-3M23 30v2M41 30v2"/><path d="M24 45c4-6 12-6 16 0"/><path d="M50 30c4 6 3 9 0 9s-4-3 0-9z" fill="#fff" stroke-width="1.6"/>',
sleep:'<path d="M18 30c2 3 6 3 8 0M38 30c2 3 6 3 8 0"/><path d="M29 42h6"/><path d="M50 9h7l-7 8h7" stroke-width="2.4"/>',
party:'<path d="M18 30c2-4 6-4 8 0M38 30c2-4 6-4 8 0"/><path d="M23 38c4 9 14 9 18 0z" fill="#1A1A1A"/><path d="M5 9l4 3M58 7l-3 5M4 22h4M60 21h-4" stroke="#6C4BD8"/>',
cool:'<path d="M14 25h36M17 25c0 9 12 9 12 0M35 25c0 9 12 9 12 0" fill="#1A1A1A"/><path d="M25 42c5 4 10 3 14-2"/>',
love:'<g fill="#1A1A1A" stroke-width="1.5"><path d="M22 32c-9-6-3-10 0-6 3-4 9 0 0 6zM42 32c-9-6-3-10 0-6 3-4 9 0 0 6z"/></g><path d="M24 40c4 6 12 6 16 0"/>',
calm:'<path d="M18 30c2 3 6 3 8 0M38 30c2 3 6 3 8 0"/><path d="M26 39c4 3 8 3 12 0"/>'},
MOOD={happy:'Going well',party:'Celebrate',think:'Thinking',worry:'Need help',wow:'Look at this',sleep:'On hold'};
const dood=(d,z=44)=>`<svg class="dd" width="${z}" height="${z}" viewBox="0 0 64 64" aria-hidden="true"><path d="${DB[d.s]||DB[0]}" fill="${DC[d.c]||DC[0]}"/><g fill="none" stroke="#1A1A1A" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round">${DF[d.m]||DF.happy}</g></svg>`;
const say=(m,s,c,t)=>`<div class="empty row" style="flex-wrap:nowrap">${dood({m,s,c},52)}<p>${t}</p></div>`;
const CO={resort:'Resort & Villas',prop:'Construction / Property Co.',hosp:'Hospitality / Management Group'};
const CL={con:['#8DB4FF','Construction'],res:['#D499E8','Reservations'],hr:['#F4E6FF','HR and admin'],x:['#E2FF38','Cross-company']};
const ST={todo:'To do',doing:'In progress',review:'Review',done:'Done'},SK=Object.keys(ST);
const IC={dash:'<rect x="3" y="3" width="7" height="8" rx="2"/><rect x="14" y="3" width="7" height="5" rx="2"/><rect x="3" y="15" width="7" height="6" rx="2"/><rect x="14" y="12" width="7" height="9" rx="2"/>',sched:'<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4M16 3v4"/>',proj:'<rect x="3" y="4" width="5" height="16" rx="2"/><rect x="10" y="4" width="5" height="10" rx="2"/><rect x="17" y="4" width="4" height="13" rx="2"/>',mine:'<circle cx="12" cy="8" r="4"/><path d="M4 21c1-5 4-7 8-7s7 2 8 7"/>',reqs:'<path d="M4 8h13l-3-3M20 16H7l3 3"/>',settings:'<path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/>'};
const ic=n=>`<svg class="ic" viewBox="0 0 24 24" aria-hidden="true">${IC[n]}</svg>`;
const pkey=u=>u.id+'.'+u.dood?.p;
/* a person's picture: photo, drawn person, or doodle */
const pic=(d,z=44,src)=>d?.k==='photo'&&src?`<img class="dd face" width="${z}" height="${z}" alt="" src="${h(src)}">`:d?.k==='person'&&d.a?Avatar.draw(d.a,z):dood(d||{},z);
const av=(p,z)=>{const u=user(p);return pic(u.dood,z,PIX[pkey(u)])};
const names=l=>l.map(p=>P[p][0]).join(', ');

/* ---------- state ---------- */
let S=null,U={me:'',page:'dash',co:'',mask:false,off:0,view:'board',pf:'',wf:'',mon:0,mp:null,md:30,ms:null,z:'fit',n:5};
/* the server clock, carried on by this device */
let t0=0,base=null;const tick=()=>{let m=base.min+Math.max(0,Math.floor((Date.now()-t0)/6e4)),d=base.date;while(m>=1440){m-=1440;d=Eng.add(d,1)}S.now={date:d,min:m}};
const today=()=>{tick();return S.now.date};
const take=()=>{S=replay();U.me=S.me;base=B.now;t0=got;tick();people();const me=user(U.me);if(me.role==='md'||me.role==='owner'||me.co==='all'){if(!U.co)U.co='all'}else U.co=me.co;if(!U.mp)U.mp=active().filter(p=>role(p)==='owner'&&p!==U.me)};
let tt;const toast=(m,u)=>{$('toast').innerHTML=`${dood({s:/done|Done|Approved|confirmed|created/.test(m)?3:0,c:/declin|delet|cancel|longer|passed/i.test(m)?5:4,m:/done|Done|Approved|confirmed|created/.test(m)?'party':/longer|passed/.test(m)?'worry':'happy'},36)}<span>${h(m)}</span>${u?`<button data-a="${u===true?'undo':u[0]}">${u===true?'Undo':u[1]}</button>`:'<span></span>'}`;$('toast').style.display='flex';clearTimeout(tt);tt=setTimeout(()=>$('toast').style.display='none',7000)};

/* ---------- what is kept on this device ----------
   t session, b last answer of the server, q changes still to send, x things to tell the person, w whose data it is, p photos.
   Only what the server sent for this person is ever stored here. */
const PV=window.DOMATRIX_PREVIEW,KEY=()=>'domatrix-1'+(PV?'-preview-'+PV.who():''),mem={};let full=false;
const LS={get(k){const n=KEY()+k;try{const v=localStorage.getItem(n);return v===null?mem[n]??null:JSON.parse(v)}catch(e){return mem[n]??null}},
set(k,v){const n=KEY()+k;try{localStorage.setItem(n,JSON.stringify(v));delete mem[n]}catch(e){mem[n]=v;if(!full){full=true;setTimeout(()=>toast('This device cannot keep an offline copy. Domatrix works only while it is open.'),300)}}},
del(...l){for(const k of l){delete mem[KEY()+k];try{localStorage.removeItem(KEY()+k)}catch(e){}}}};
let PIX={},B=null,got=0,Q=[],X=[],token='',net='on',calls=0,flying=[];
const read=()=>{const b=LS.get('b');B=b?.state||null;got=b?.got||0;Q=LS.get('q')||[];X=LS.get('x')||[];token=LS.get('t')||'';PIX=LS.get('p')||{}};
const wipe=(...keep)=>{LS.del(...['t','b','q','x','w','p'].filter(k=>!keep.includes(k)));read()};
/* the device clock may be wrong: count from the server's */
const clock=()=>B?B.ts+(Date.now()-got):Date.now();
const copy=o=>JSON.parse(JSON.stringify(o));
/* runs a task action on D with the server's own code; a refused one changes nothing */
const act=(D,o)=>{const before=JSON.stringify(D.tasks);Object.assign(D,{ts:o.when,w:[],flags:[]});try{return Act[o.a](D,D.me,{...copy(o.d),when:o.when})}catch(e){D.tasks=JSON.parse(before);throw e}};
/* what the screen shows = the last answer of the server + the changes it has not seen yet */
const replay=()=>{const D=copy(B);for(const o of Q)try{act(D,o)}catch(e){/* the server decides, and says why */}return D};

/* ---------- talking to the server ---------- */
const OFF='This needs the internet. Tasks can be changed without it.';
const call=(a,d)=>{const body=JSON.stringify({t:token,a,d:d||{},h:Object.keys(PIX)});return PV?PV.call(body).then(JSON.parse):fetch(window.DOMATRIX_API,{method:'POST',body,credentials:'omit',signal:AbortSignal.timeout(6e4)}).then(r=>{if(!r.ok)throw new Error('HTTP '+r.status);return r.json()})};
let line=Promise.resolve(),undo=null;const load=n=>{calls+=n;$('load').classList.toggle('on',calls>0);chip()};
const next=f=>{const p=line.then(f);line=p.catch(()=>{});return p};
const store=r=>{B=r.state;got=Date.now();LS.set('b',{state:B,got});const all={...PIX,...r.pics},keep={};for(const u of B.users)if(all[pkey(u)])keep[pkey(u)]=all[pkey(u)];if(Object.keys(keep).join()!==Object.keys(PIX).join()){PIX=keep;LS.set('p',PIX)}};
const paint=()=>{if(!S||gd)return;take();render()};
/* the session ended: unsent changes wait for the same person. Taken off the list: everything goes */
const out=r=>{const n=Q.length;if(r.out==='expired'){wipe('q','x','w');door('',n?`Please sign in again. ${n} change${n>1?'s':''} on this device will be sent after that.`:'Please sign in again.')}else{wipe();fail(r.error)}};
/* sends waiting changes and fetches the newest data. Returns an error text, or '' */
const WHAT={title:'the title',place:'the project',status:'the status',person:'who does it',priority:'the priority',dates:'the dates',mood:'the mood',notes:'the notes',subtasks:'the subtasks'};
const sync=()=>next(async()=>{if(!token)return'';load(1);let r;try{
do{Q=LS.get('q')||Q;const mine=LS.get('w');flying=mine&&B?Q.slice(0,40):[];r=await call('sync',{ops:flying});net='on';
if(r.out){out(r);return r.error}
if(!r.ok)return r.error;
if(mine&&mine!==r.state.me){Q=[];X=[];LS.del('q','x')}LS.set('w',r.state.me);
const did=r.results.map(x=>x.id),news=[];
for(const x of r.results){const o=flying.find(o=>o.id===x.id);if(!x.ok)news.push({t:o.t,m:x.error,n:o.d.task?.note||''});else for(const f of x.flags||[])news.push({t:f.title,m:f.what==='deleted'?'Someone changed this task after you deleted it, so it was kept.':`You and someone else both changed ${WHAT[f.what]}. ${f.mine?'Yours is newer and was kept.':'Theirs is newer and was kept.'}`})}
Q=(LS.get('q')||Q).filter(o=>!did.includes(o.id));LS.set('q',Q);if(news.length){X=X.concat(news).slice(-50);LS.set('x',X)}
flying=[];store(r);if(news.length)setTimeout(()=>toast(news.length>1?`${news.length} changes need a look.`:`${news[0].t}: ${news[0].m}`,['status','Show']),50)}while(Q.length);
return''}catch(e){net='off';return'No answer from the server. Check your internet connection, then try again.'}finally{flying=[];load(-1);if(net==='off'||Q.length)again();else wait=2e4}});
let tm,wait=2e4;const again=()=>{clearTimeout(tm);tm=setTimeout(()=>refresh(),wait);wait=Math.min(wait*2,3e5)};
const refresh=()=>{if(S)sync().then(()=>S&&paint())};
/* an action that needs an answer now: a booking, an approval, a setting */
const send=(a,data)=>{if(PV?PV.off():!navigator.onLine){net='off';chip();return Promise.resolve({ok:false,error:OFF})}const go=()=>next(async()=>{load(1);try{const r=await call(a,data);net='on';if(r.out)out(r);else if(r.ok){store(r);paint();if(r.state.warn)setTimeout(()=>toast(r.state.warn),50)}return r}catch(e){net='off';return{ok:false,lost:true,error:'No answer from the server. Check if it was saved before you try again.'}}finally{load(-1)}});
return(Q.length?sync():Promise.resolve('')).then(e=>e&&Q.length?{ok:false,error:net==='off'?OFF:e}:go())};
/* tells the result of such an action */
const done=(p,msg)=>p.then(r=>{if(!r.ok){if(!r.out)toast(r.error);if(S&&!r.lost&&net==='on')refresh();else if(S)paint();return r}undo=null;toast(typeof msg==='function'?msg(r):msg);return r});
/* task changes show at once and wait in Q until the server has them. Returns an error text, or true */
const uid=()=>'x'+crypto.randomUUID().replace(/-/g,'').slice(0,12);
const change=(msg,a,d,t)=>{const prev=copy(S.tasks),o={id:uid(),a,d,when:clock(),t:t||prev.find(x=>x.id===d.id)?.title||'Task'};
try{act(S,o)}catch(e){if(!e.user)console.error(e);return e.user?e.message:'This change could not be saved.'}
const ids=[...new Set([...prev,...S.tasks].map(x=>x.id))],by=l=>Object.fromEntries(l.map(x=>[x.id,JSON.stringify(x)])),p=by(prev),n=by(S.tasks),touched=ids.filter(i=>p[i]!==n[i]);
if(!touched.length&&a!=='taskUndo')return true;
Q=(LS.get('q')||Q).concat(o);LS.set('q',Q);undo=a==='taskUndo'?null:{id:o.id,tasks:prev.filter(x=>touched.includes(x.id)),remove:touched.filter(i=>!p[i])};
paint();toast(typeof msg==='function'?msg(touched):msg,!!undo);refresh();return true};
const quick=(msg,a,d)=>{const e=change(msg,a,d);if(e!==true){paint();toast(e)}};
const takeBack=u=>{if(Q.some(o=>o.id===u.id)&&!flying.some(o=>o.id===u.id)){Q=(LS.get('q')||Q).filter(o=>o.id!==u.id);LS.set('q',Q);paint();toast('Change undone');return}
const bases={};for(const t of u.tasks){const c=S.tasks.find(x=>x.id===t.id);if(c)bases[t.id]=copy(c)}
const e=change('Change undone','taskUndo',{tasks:u.tasks,remove:u.remove,bases},(u.tasks[0]||S.tasks.find(t=>t.id===u.remove[0]))?.title);if(e!==true)toast(e)};
/* a dialog stays open until it is saved, and shows what went wrong */
const save=(a,data,msg)=>OFFLINE.includes(a)?change(msg,a,data,data.task?.title):send(a,data).then(r=>{if(!r.ok)return r.error;done(Promise.resolve(r),msg);return true});
/* the small sign at the top: is everything saved? */
const chip=()=>{const e=$('sy');if(!e)return;const n=Q.length,off=PV?PV.off():net==='off'||!navigator.onLine,t=X.length?`${X.length} to check`:off?`Offline${n?`, ${n} waiting`:''}`:n?`Saving ${n}`:'Saved';
e.innerHTML=`<i class="dot" style="background:${X.length?'#C8371B':off?'var(--peach)':n?'var(--lime)':'#7FE0A8'}"></i><span class="st">${t}</span>`;e.setAttribute('aria-label',t+'. Show details')};

/* ---------- what this person sees ----------
   The server already removed everything hidden. Eng repeats the rules for the MD's own preview. */
const live=f=>(...a)=>{tick();return f(S,...a)};
const owner=live(Eng.owner),famSee=live(Eng.famSee),busy=live(Eng.busy),free=live(Eng.free),joint=live(Eng.joint),starts=live(Eng.starts),nextSlots=live(Eng.nextSlots),instant=live(Eng.instant),canEdit=live(Eng.editTask);
const seeEvent=(e,v)=>v==='_staff'||!Eng.seeEvent(S,e,v)?{date:e.date,s:e.s,e:e.e,masked:true}:e;
const projs=()=>S.projects.filter(p=>!p.arch&&(U.co==='all'||p.shared||p.co===U.co));
const tasks=()=>{const l=projs().map(p=>p.id);return S.tasks.filter(t=>t.space==='team'&&l.includes(t.proj))};

/* ---------- pieces ---------- */
const evStyle=e=>e.kind==='personal'?'background:var(--peach)':e.kind==='walk'?'background:var(--blue)':e.who.some(p=>['owner','guest'].includes(role(p)))?'background:var(--lime)':e.who.some(p=>role(p)==='con')?'background:var(--blue)':e.who.some(p=>role(p)==='res')?'background:var(--wis)':'background:#EBD3FB';
const calendar=(max,px,id)=>{const w=document.documentElement.clientWidth-(innerWidth>900?300:32),n=U.n=Math.min(max,w<520?2:w<760?4:max),v=U.me==='md'?(U.mask?'_staff':'md'):U.me,A=480,B=1200,H=(B-A)/60*px;
 const days=Array.from({length:n},(_,i)=>add(today(),i+(id==='big'?U.off*n:0)));
 const pos=(s,e)=>{s=Math.max(s,A);e=Math.min(e,B);return`top:${(s-A)/60*px}px;height:${Math.max((e-s)/60*px-2,19)}px`};
 return`<div class="cal" style="grid-template-columns:50px repeat(${n},minmax(0,1fr))"><div></div>${days.map(d=>`<div class="hd ${d===today()?'now':''}">${fd(d,{weekday:'short'})}<b>${D(d).getDate()}</b></div>`).join('')}
 <div class="hrs" style="height:${H}px">${[...Array(12).keys()].map(i=>i?`<span style="top:${i*px}px">${T(A+i*60)}</span>`:'').join('')}</div>
 ${days.map(d=>`<div class="col" style="height:${H}px;background-size:100% ${px}px">${free('md',d,v==='_staff'?'_x':v).map(([s,e])=>`<button class="ev open" style="${pos(s,e)}${e-s<30?`;height:${15/60*px-1}px;font-size:0`:''}" data-a="book" data-d="${d}" data-s="${s}" aria-label="Open ${fd(d)} ${T(s)} to ${T(e)}, book">Open${e-s>=60?`<span>${T(s)}–${T(e)}</span>`:''}</button>`).join('')}
 ${busy('md',d,v).filter(e=>e.e>A&&e.s<B).map(e=>seeEvent(e,v)).map(e=>e.masked?`<div class="ev busy" style="${pos(e.s,e.e)}">Busy</div>`:e.rule&&U.me!=='md'?`<div class="ev" style="${pos(e.s,e.e)};${evStyle(e)}">${h(e.title)}<span>${T(e.s)}–${T(e.e)}</span></div>`:`<button class="ev ${e.kind==='request'?'pend':''}" style="${pos(e.s,e.e)};${e.kind==='request'?'':evStyle(e)}" data-a="${e.rule?'go':e.kind==='request'?'go':'event'}" data-id="${e.rule?'settings':e.kind==='request'?'reqs':e.id}" title="${h(e.title)} ${T(e.s)}–${T(e.e)}">${h(e.title)}<span>${T(e.s)}–${T(e.e)}</span></button>`).join('')}</div>`).join('')}</div>`};
const maskSeg=()=>U.me==='md'?`<div class="seg" role="group" aria-label="Calendar view"><button data-a="mask" data-id="" aria-pressed="${!U.mask}">My full view</button><button data-a="mask" data-id="1" aria-pressed="${U.mask}">What staff see</button></div>`:`<span class="tag" style="background:var(--lil)">${famSee(U.me)?'Family details shown to you':'Private details hidden'}</span>`;
const myReqs=()=>S.reqs.filter(r=>U.me==='md'||r.by===U.me);
const stTag=r=>{const m={pending:['Waiting for MD','var(--peach)'],suggested:['New time offered','var(--lime)'],confirmed:['Confirmed','#BFEBD0'],denied:['Declined','#E9E4D8']}[r.status];return`<span class="tag" style="background:${m[1]}">${m[0]}</span>`};
const reqCard=r=>`<div class="req"><div class="row sp" style="align-items:start;flex-wrap:nowrap"><div><h3>${h(r.title)}</h3><p class="s">${fd(r.date)}, ${T(r.s)}–${T(r.s+r.dur)} · from ${P[r.by][0]}${r.who.length>2?' · with '+names(r.who.filter(p=>p!==r.by&&p!=='md')):''}</p></div>${stTag(r)}</div>${r.note?`<p style="font-size:15px">${h(r.note)}</p>`:''}
 <div class="row">${U.me==='md'&&r.status==='pending'?`<button class="btn k" data-a="ok" data-id="${r.id}">Approve</button><button class="btn" data-a="alt" data-id="${r.id}">Suggest time</button><button class="btn" data-a="no" data-id="${r.id}">Decline</button>`:''}${U.me===r.by&&r.status==='suggested'?`<button class="btn k" data-a="take" data-id="${r.id}">Accept new time</button>`:''}${U.me===r.by&&(r.status==='pending'||r.status==='suggested')?`<button class="btn" data-a="drop" data-id="${r.id}">Withdraw</button>`:''}</div></div>`;
const dueTxt=t=>t.due?`<span class="${t.due<today()&&t.status!=='done'?'late':''}">${t.due<today()&&t.status!=='done'?'Overdue, ':''}${t.due===today()?'Today':fd(t.due,{day:'numeric',month:'short'})}</span>`:'No date';
const pcol=t=>t.space==='family'?'#FFB693':t.space==='work'?'#F0EADC':CL[S.projects.find(p=>p.id===t.proj)?.cat||'x'][0];
const projCard=p=>{const l=S.tasks.filter(t=>t.proj===p.id),d=l.filter(t=>t.status==='done').length,late=l.filter(t=>t.status!=='done'&&t.due&&t.due<today()).length,nx=l.filter(t=>t.status!=='done').sort((a,b)=>(a.due||'9')<(b.due||'9')?-1:1)[0];
 return`<button class="pj" style="background:${CL[p.cat][0]}" data-a="openp" data-id="${p.id}"><h3>${h(p.name)}</h3><span style="font-size:14px">${P[p.lead][0]}${p.shared?' · shared with all companies':''}</span><span style="font-size:14px">${nx?'Next: '+h(nx.title):'No open tasks'}</span><span class="bar"><i style="width:${l.length?d/l.length*100:0}%"></i></span><span style="font-size:14px;font-weight:600">${d} of ${l.length} done${late?` · ${late} overdue`:''}</span></button>`};

/* ---------- gantt ---------- */
const gap=(a,b)=>Eng.gap(a,b),prog=t=>t.status==='done'?100:t.subs.length?Math.round(t.subs.filter(s=>s.d).length/t.subs.length*100):t.status==='review'?80:t.status==='doing'?40:0;
const late=t=>{const p=t.after&&S.tasks.find(x=>x.id===t.after);return p?.due&&(t.start||t.due)<=p.due};
let G={};
const gantt=(l,pl)=>{const all=l.filter(t=>t.due),no=l.length-all.length;if(!all.length)return`<section class="card">${say('think',2,1,'No tasks with dates yet. Add a start and due date to see them here.')}</section>`;
const lo=all.reduce((a,t)=>[a,t.start||t.due,t.due].sort()[0],today()),hi=all.reduce((a,t)=>t.due>a?t.due:a,today());
const f=D(lo),e=D(hi),from=iso(new Date(f.getFullYear(),f.getMonth(),1)),to=add(iso(new Date(e.getFullYear(),e.getMonth()+1,0)),12),n=gap(from,to)+1;
const nm=innerWidth<640?128:230,av0=Math.min(innerWidth,1360+0)-(innerWidth>900?340:62)-nm,px=U.z==='week'?16:U.z==='month'?6:Math.max(av0/n,1.6),W=Math.round(n*px);G={px};
const ms=[];for(let d=new Date(f.getFullYear(),f.getMonth(),1);iso(d)<=to;d=new Date(d.getFullYear(),d.getMonth()+1,1))ms.push(iso(d));
const X=d=>gap(from,d)*px,wk=[];if(U.z==='week')for(let d=from;d<=to;d=add(d,1))if(dow(d)===1)wk.push(d);
let y=0;const at={};const rows=pl.map(p=>{const ts=all.filter(t=>t.proj===p.id).sort((a,b)=>(a.start||a.due)<(b.start||b.due)?-1:1);if(!ts.length)return'';y+=44;
const a=ts.reduce((m,t)=>(t.start||t.due)<m?t.start||t.due:m,'9'),b=ts.reduce((m,t)=>t.due>m?t.due:m,'');
return`<div class="gr gp"><div class="gn"><b>${h(p.name)}</b></div><div class="gt" style="width:${W}px"><i class="gs" style="left:${X(a)}px;width:${Math.max(X(b)-X(a)+px,4)}px"></i></div></div>`+ts.map(t=>{const s=t.start||t.due,x=X(s),w=Math.max((gap(s,t.due)+1)*px,8);at[t.id]={y:y+21,x,r:x+w};y+=42;const bad=late(t),od=t.due<today()&&t.status!=='done',lab=`${h(t.title)}, ${fd(s)} to ${fd(t.due)}, ${prog(t)}% done${bad?', starts before the task it waits for ends':''}`,left=x+w+90>W;
return`<div class="gr"><button class="gn" data-a="task" data-id="${t.id}">${av(t.who,24)}<span>${h(t.title)}</span></button><div class="gt" style="width:${W}px">${t.ms?`<button class="gm" data-a="task" data-id="${t.id}" ${canEdit(t,U.me)?`data-g="${t.id}"`:''} style="left:${x+px/2-11}px" title="${lab}" aria-label="${lab}"></button>`:`<button class="gb ${bad||od?'bad':''}" data-a="task" data-id="${t.id}" ${canEdit(t,U.me)?`data-g="${t.id}"`:''} style="left:${x}px;width:${w}px;background:${pcol(t)}" title="${lab}" aria-label="${lab}"><i style="width:${prog(t)}%"></i><u></u></button>`}<span class="gl ${bad||od?'late':''}" style="${left?`right:${W-x+(t.ms?16:8)}px`:`left:${x+w+(t.ms?16:8)}px`}">${bad?'Clash':od?'Overdue':fd(t.due,{day:'numeric',month:'short'})}</span></div></div>`}).join('')}).join('');
const dep=all.filter(t=>at[t.after]&&at[t.id]).map(t=>{const a=at[t.after],b=at[t.id],m=Math.max(a.r+5,b.x-6);return`<path d="M${a.r} ${a.y}H${m}V${b.y-(b.y>a.y?14:-14)}" ${late(t)?'stroke="#C8371B"':''}/>`}).join('');
return`<section class="card stack"><div class="row sp"><div><h2>Timeline</h2><p class="s">${fd(all.map(t=>t.start||t.due).sort()[0],{day:'numeric',month:'short',year:'numeric'})} to ${fd(all.map(t=>t.due).sort().at(-1),{day:'numeric',month:'short',year:'numeric'})}. ${innerWidth>900?'Drag a bar to move it, or its right end to change the length.':'Tap a bar to change its dates.'} Linked tasks move along.</p></div><div class="seg" role="group" aria-label="Zoom">${[['fit','Fit'],['month','Months'],['week','Weeks']].map(([k,v])=>`<button data-a="zoom" data-id="${k}" aria-pressed="${U.z===k}">${v}</button>`).join('')}</div></div>
<div class="gw2" id="gw" tabindex="0" role="region" aria-label="Gantt chart"><div style="width:${nm+W}px;position:relative;--nm:${nm}px"><div class="gr gh"><div class="gn"></div><div class="gt" style="width:${W}px">${ms.map(d=>`<span style="left:${X(d)}px">${px*30<34?fd(d,{month:'narrow'}):fd(d,D(d).getMonth()&&d!==ms[0]||px*30<70?{month:'short'}:{month:'short',year:'numeric'})}</span>`).join('')}${wk.map(d=>`<em style="left:${X(d)}px">${D(d).getDate()}</em>`).join('')}</div></div>
<div style="position:relative">${rows}<svg class="gd" style="left:${nm}px" width="${W}" height="${y}">${ms.map(d=>`<line x1="${X(d)}" x2="${X(d)}" y2="${y}"/>`).join('')}${dep}<line class="nw" x1="${X(today())}" x2="${X(today())}" y2="${y}"/></svg></div></div></div>
<div class="row s"><span class="row" style="gap:6px"><i style="width:3px;height:16px;background:#6C4BD8"></i>Today</span><span class="row" style="gap:6px"><i class="gm" style="position:static;width:14px;height:14px"></i>Milestone</span><span>Dark line inside a bar is progress</span>${no?`<span>${no} task${no>1?'s':''} without a date not shown</span>`:''}</div></section>`};
const shift=(id,ds,de)=>{const t=S.tasks.find(t=>t.id===id);quick(l=>l.length>1?`Dates changed, ${l.length-1} linked task${l.length>2?'s':''} moved too`:'Dates changed','taskDates',{id,ds,de,was:{start:t.start,due:t.due}})};
const status=(id,s,msg)=>quick(msg,'taskStatus',{id,status:s,was:S.tasks.find(t=>t.id===id).status});

const mypic=()=>`<section class="card row" style="flex-wrap:nowrap;gap:16px">${av(U.me,72)}<div class="grow"><h2>Your picture</h2><p class="s">Pick a doodle, build a person or use a photo. Everyone on Domatrix sees it.</p></div><button class="btn k" data-a="look">Change</button></section>`;
/* ---------- this device ---------- */
/* an iPad says it is a Mac, but a Mac has no touch screen */
const ios=/iPhone|iPad|iPod/.test(navigator.userAgent)||(/Macintosh/.test(navigator.userAgent)&&navigator.maxTouchPoints>1),home=()=>!!navigator.standalone||matchMedia('(display-mode: standalone)').matches;
let ask=null;addEventListener('beforeinstallprompt',e=>{e.preventDefault();ask=e;if(S&&U.page==='settings'&&!dl)render()});
const steps=()=>ios?'In Safari, tap the Share button, then Add to Home Screen.':/Android/.test(navigator.userAgent)?'In Chrome, tap the three dots at the top right, then Add to Home screen.':'In Chrome or Edge, click the install icon at the right end of the address bar.';
const dev=()=>`<section class="card stack"><h2>This device</h2><p class="s">Domatrix opens without internet and keeps a copy of what you can see. Without internet you can add and change tasks. Meetings, approvals and settings need internet.</p>${home()||PV?'':`<div class="row sp"><div class="grow"><b style="font-weight:600">Install Domatrix</b>${ask?'':`<p class="s">${steps()}</p>`}</div>${ask?'<button class="btn k" data-a="install">Install</button>':''}</div>`}${PV?'':'<div class="row sp"><p class="s grow">On a shared device, sign out when you finish.</p><button class="btn" data-a="bye">Sign out</button></div>'}</section>`;

/* ---------- pages ---------- */
const pg={
dash(){const me=U.me,own=active().filter(p=>role(p)==='owner'),pend=S.reqs.filter(r=>me==='md'?r.status==='pending':r.by===me&&['pending','suggested'].includes(r.status)),open=tasks().filter(t=>t.status!=='done'),fam=S.tasks.filter(t=>t.space==='family'&&t.who===me&&t.status!=='done'),mine=open.filter(t=>t.who===me);
const nx=nextSlots(me==='md'?['md',...own]:[...new Set(['md',me])],30,me,1)[0];
return`<section class="hero"><svg viewBox="0 0 260 180" preserveAspectRatio="xMaxYMin slice" fill="none" stroke-width="26" aria-hidden="true"><circle cx="75" cy="12" r="38" stroke="#D499E8"/><circle cx="222" cy="22" r="58" stroke="#E2FF38"/><circle cx="128" cy="158" r="40" stroke="#D499E8"/><circle cx="238" cy="168" r="26" stroke="#8DB4FF"/></svg>
<div class="row" style="flex-wrap:nowrap;gap:16px">${av(me,68)}<h1>Hi ${P[me][0]}, here is your day</h1></div><p>${nx?`${me==='md'?['You',...own.map(p=>P[p][0])].join(', ').replace(/, ([^,]*)$/,' and $1')+(own.length?' are next free together':' are next free'):'The MD is next open for you'} ${nx.d===today()?'today':fd(nx.d)} at ${T(nx.s)}.`:'No open time in the next three weeks.'}</p>
<div class="row" style="margin-top:18px"><button class="pill" data-a="go" data-id="proj"><i class="dot" style="background:var(--blue)"></i><b>${projs().length}</b> projects</button><button class="pill" data-a="go" data-id="reqs"><i class="dot" style="background:var(--wis)"></i><b>${pend.length}</b> ${me==='md'?'to approve':'requests open'}</button><button class="pill" data-a="minef"><i class="dot" style="background:var(--lime)"></i><b>${mine.length}</b> team task${mine.length===1?'':'s'} for you</button>${me==='md'?`<button class="pill" data-a="go" data-id="mine"><i class="dot" style="background:var(--peach)"></i><b>${fam.length}</b> family</button>`:''}</div></section>
<div class="two"><section class="card"><div class="row sp"><h2>${me==='md'?'Your schedule':'MD availability'}</h2>${maskSeg()}</div>${calendar(5,44,'small')}<p class="s" style="margin-top:10px">Tap any open block to book it.${PV?' All tasks and meetings here are sample data.':''}</p></section>
<div class="stack" style="gap:20px"><section class="card stack"><div class="row sp"><h2>${me==='md'?'Waiting for you':'Your requests'}</h2><button class="btn" data-a="go" data-id="reqs">See all</button></div>${pend.slice(0,2).map(reqCard).join('')||say('calm',0,2,'Nothing waiting. Enjoy the quiet.')}</section></div></div>
<div class="two"><section class="card stack"><div class="row sp"><h2>Projects</h2><button class="btn" data-a="go" data-id="proj">Open board</button></div><div class="grid3">${projs().map(projCard).join('')||'<p class="empty">No projects in this company yet.</p>'}</div></section>
<section class="card"><h2 style="margin-bottom:8px">Quick book</h2>${(me==='md'?active().filter(p=>p!=='md'&&role(p)!=='guest').slice(0,7):['md',...own].filter(p=>p!==me)).map(p=>{const s=nextSlots([...new Set(['md',me,p])],me==='md'?30:15,me,1)[0];return`<div class="per">${av(p)}<div class="grow"><b style="font-weight:600">${p==='md'?'MD':(me==='md'?'':'MD + ')+P[p][0]}</b><p class="s">${s?(s.d===today()?'Today':fd(s.d))+', '+T(s.s):'No open time'}</p></div><button class="btn" data-a="book" data-p="${p}" ${s?`data-d="${s.d}" data-s="${s.s}"`:'disabled'}>Book</button></div>`}).join('')}</section></div>`},
sched(){const me=U.me,ppl=[...new Set(['md',...U.mp.filter(p=>user(p)?.on)])],sl=nextSlots(ppl,U.md,me,8);if(!U.ms||!sl.some(x=>x.d===U.ms.d&&x.s===U.ms.s))U.ms=sl[0]||null;const d=U.ms?.d||today(),X=m=>Math.max(0,Math.min(100,(m-480)/720*100)),bars=l=>l.map(([s,e])=>`<i style="left:${X(s)}%;width:${X(e)-X(s)}%"></i>`).join('');
return`<h1>Schedule and availability</h1><section class="card stack"><div class="row sp"><div><h2>Find joint time</h2><p class="s">Blue is free. Lime is when everyone is free.</p></div><div class="row"><label class="s" for="mdur">Length</label><select id="mdur" data-c="mdur" style="width:auto">${[15,30,45,60,90,120].map(x=>`<option value="${x}" ${x===U.md?'selected':''}>${x} min</option>`).join('')}</select></div></div>
<div class="row"><span class="chk" style="background:var(--ink);color:#fff">MD</span>${active().filter(p=>p!=='md').map(p=>`<label class="chk"><input type="checkbox" id="mp-${p}" data-c="mp" value="${p}" ${U.mp.includes(p)?'checked':''}>${P[p][0]}</label>`).join('')}</div>
<b style="font-weight:600">${fd(d,{weekday:'long',day:'numeric',month:'long'})}</b><div class="tl">${ppl.map(p=>`<span>${P[p][0]}</span><div class="b">${bars(free(p,d,me))}</div>`).join('')}<b>Everyone</b><div class="b j">${bars(joint(ppl,d,me))}</div><span></span><div class="ax"><span>08</span><span>11</span><span>14</span><span>17</span><span>20</span></div></div>
<h3>Next openings</h3><div class="slots">${sl.map(x=>`<button class="btn" data-a="pick" data-d="${x.d}" data-s="${x.s}" aria-pressed="${U.ms.d===x.d&&U.ms.s===x.s}">${fd(x.d)}<br><span class="s">${T(x.s)}–${T(x.e)}</span></button>`).join('')||'<p class="empty">No shared time in the next three weeks. Try a shorter meeting or fewer people.</p>'}</div>${U.ms?`<div><button class="btn l" data-a="bookj">Book ${fd(U.ms.d)}, ${T(U.ms.s)}</button></div>`:''}</section>
<section class="card"><div class="row sp"><h2>${me==='md'?'Your calendar':'MD calendar'}</h2><div class="row">${maskSeg()}<button class="btn" data-a="off" data-id="-1" aria-label="Earlier days">‹</button><button class="btn" data-a="off" data-id="0">Today</button><button class="btn" data-a="off" data-id="1" aria-label="Later days">›</button>${me==='md'?'<button class="btn" data-a="block">Block time</button>':''}</div></div>${calendar(6,50,'big')}</section>`},
proj(){let l=tasks().filter(t=>(!U.pf||t.proj===U.pf)&&(!U.wf||t.who===U.wf));const pl=projs();
const card=t=>{const i=SK.indexOf(t.status),ed=canEdit(t,U.me);return`<article class="tk" ${ed?`draggable="true" data-t="${t.id}"`:''}><button data-a="task" data-id="${t.id}"><span class="bar" style="background:${pcol(t)};width:52px"></span><span class="row" style="flex-wrap:nowrap;align-items:start"><span class="grow">${h(t.title)}</span>${t.mood?`<span title="${MOOD[t.mood]}">${dood({s:3,c:{party:1,worry:5,think:0,wow:3,sleep:2}[t.mood]??4,m:t.mood},34)}</span>`:''}</span><span class="s row" style="gap:6px;flex-wrap:nowrap">${av(t.who,24)}<span>${P[t.who][0]} · ${dueTxt(t)}${t.subs.length?` · ${t.subs.filter(s=>s.d).length}/${t.subs.length}`:''}</span></span></button><div class="mv">${t.pri!=='Normal'?`<span class="tag" style="background:${t.pri==='Urgent'?'var(--lime)':'#F0EADC'}">${t.pri}</span>`:'<span></span>'}<span>${ed&&i?`<button data-a="mv" data-id="${t.id}" data-n="${SK[i-1]}" aria-label="Move to ${ST[SK[i-1]]}">‹</button>`:''}${ed&&i<3?`<button data-a="mv" data-id="${t.id}" data-n="${SK[i+1]}" aria-label="Move to ${ST[SK[i+1]]}">›</button>`:''}</span></div></article>`};
let body='';if(U.view==='board')body=`<div class="board">${SK.map(s=>{const c=l.filter(t=>t.status===s).sort((a,b)=>(a.due||'9')<(b.due||'9')?-1:1);return`<section class="lane" data-lane="${s}"><div class="row sp"><h3>${ST[s]}</h3><span class="s">${c.length}</span></div>${c.map(card).join('')}</section>`}).join('')}</div>`;
if(U.view==='list')body=pl.filter(p=>!U.pf||p.id===U.pf).map(p=>`<details class="card" open><summary><span class="dot" style="background:${CL[p.cat][0]};width:16px;height:16px;border:1px solid #1a1a1a55"></span><h2>${h(p.name)}</h2><span class="s">${P[p.lead][0]}</span></summary>${l.filter(t=>t.proj===p.id).map(t=>`<div class="li"><input type="checkbox" id="d-${t.id}" data-c="done" ${canEdit(t,U.me)?'':'disabled'} value="${t.id}" ${t.status==='done'?'checked':''} aria-label="Done: ${h(t.title)}"><button class="t ${t.status==='done'?'done':''}" data-a="task" data-id="${t.id}">${h(t.title)}</button><span class="s">${ST[t.status]} · ${dueTxt(t)}</span></div>${t.subs.map((s,i)=>`<div class="li sub"><input type="checkbox" id="s-${t.id}-${i}" data-c="sub" ${canEdit(t,U.me)?'':'disabled'} value="${t.id}|${i}" ${s.d?'checked':''} aria-label="${h(s.t)}"><span class="${s.d?'done':''}">${h(s.t)}</span></div>`).join('')}`).join('')||say('think',2,1,'No tasks match.')}</details>`).join('');
if(U.view==='cal'){const n=new Date(),f=new Date(n.getFullYear(),n.getMonth()+U.mon,1),nm=f.toLocaleDateString('en-GB',{month:'long',year:'numeric'}),st=add(iso(f),-((f.getDay()+6)%7)),ym=iso(f).slice(0,7),chip=t=>`<button style="background:${pcol(t)}" class="${t.status==='done'?'done':''}" data-a="task" data-id="${t.id}">${h(t.title)}</button>`;
 body=`<section class="card"><div class="row sp"><h2>${nm}</h2><div class="row"><button class="btn" data-a="mon" data-id="-1" aria-label="Previous month">‹</button><button class="btn" data-a="mon" data-id="1" aria-label="Next month">›</button></div></div>`;
 if(innerWidth<640){const m=l.filter(t=>t.due?.startsWith(ym)).sort((a,b)=>a.due<b.due?-1:1);body+=m.map(t=>`<div class="li"><b style="width:62px;font-size:14px">${fd(t.due,{weekday:'short',day:'numeric'})}</b><button class="t" data-a="task" data-id="${t.id}">${h(t.title)}</button><i class="dot" style="background:${pcol(t)}"></i></div>`).join('')||'<p class="empty">No tasks due this month.</p>'}
 else{const c=[];for(let d=st;c.length<42&&(d.slice(0,7)<=ym||c.length%7);d=add(d,1))c.push(d);body+=`<div class="mon">${['Mon','Tue','Wed','Thu','Fri','Sat','Sun'].map(x=>`<div class="dh">${x}</div>`).join('')}${c.map(d=>`<div class="${d.startsWith(ym)?'':'off'}">${d===today()?`<b>${D(d).getDate()} · Today</b>`:D(d).getDate()}${l.filter(t=>t.due===d).map(chip).join('')}</div>`).join('')}</div>`}body+='</section>'}
if(U.view==='gantt')body=gantt(l,pl);
return`<div class="row sp"><h1>Projects and tasks</h1><div class="seg" role="group" aria-label="View">${[['board','Board'],['list','List'],['cal','Calendar'],['gantt','Gantt']].map(([k,n])=>`<button data-a="view" data-id="${k}" aria-pressed="${U.view===k}">${n}</button>`).join('')}</div></div>
<div class="row"><select id="pf" data-c="pf" aria-label="Project" style="width:auto;max-width:100%"><option value="">All projects</option>${pl.map(p=>`<option value="${p.id}" ${U.pf===p.id?'selected':''}>${h(p.name)}</option>`).join('')}</select><select id="wf" data-c="wf" aria-label="Person" style="width:auto"><option value="">Everyone</option>${active().map(p=>`<option value="${p}" ${U.wf===p?'selected':''}>${P[p][0]}</option>`).join('')}</select>${role(U.me)==='guest'?'':'<button class="btn" data-a="newp">New project</button>'}${(q=>q&&Eng.editProj(S,q,U.me)?`<button class="btn" data-a="newp" data-id="${q.id}">Edit project</button>`:'')(S.projects.find(p=>p.id===U.pf))}</div>${pl.length?body:say('happy',0,4,role(U.me)==='guest'?'No projects are shared with you yet.':'No projects here yet. Press New project to add the first one.')}${(o=>o.length?`<details class="card"><summary><b style="font-weight:600">Archived projects</b></summary>${o.map(p=>`<div class="li"><span class="t">${h(p.name)}</span><button class="btn" data-a="newp" data-id="${p.id}">Open</button></div>`).join('')}</details>`:'')(S.projects.filter(p=>p.arch&&Eng.editProj(S,p,U.me)))}`},
mine(){const L=(sp,title,sub,bg)=>{const l=S.tasks.filter(t=>t.space===sp&&t.who===U.me);return`<section class="card" style="background:${bg}"><h2>${title}</h2><p class="s" style="color:#3f3b34;margin:4px 0 12px">${sub}</p>${l.map(t=>`<div class="li" style="border-color:#1a1a1a22;padding-left:0"><input type="checkbox" id="d-${t.id}" data-c="done" ${canEdit(t,U.me)?'':'disabled'} value="${t.id}" ${t.status==='done'?'checked':''} aria-label="Done: ${h(t.title)}"><button class="t ${t.status==='done'?'done':''}" data-a="task" data-id="${t.id}">${h(t.title)}</button><span style="font-size:14px">${t.share?'Shared · ':''}${dueTxt(t)}</span></div>`).join('')||say('party',3,1,'All clear here.')}<button class="btn" style="margin-top:12px" data-a="task" data-sp="${sp}">Add ${sp==='family'?'family':'personal'} task</button></section>`};
const sh=U.me==='md'?S.tasks.filter(t=>t.space==='work'&&t.share&&t.who!=='md'):[];
return`<h1>Personal space</h1><div class="two" style="${U.me==='md'?'grid-template-columns:repeat(auto-fit,minmax(min(100%,340px),1fr))':''}">${L('work','My own work',U.me==='md'?'Only you see this list.':'Only you see this list, unless you share a task with the MD.','#fff')}${U.me==='md'?L('family','Family and kids','Your to-do list. Nobody else can see it, siblings included.','#FFD9C6'):''}</div>${sh.length?`<section class="card"><h2>Shared with you by the team</h2>${sh.map(t=>`<div class="li" style="padding-left:0">${av(t.who)}<button class="t" data-a="task" data-id="${t.id}">${h(t.title)}<br><span class="s">${P[t.who][0]}</span></button><span class="s">${dueTxt(t)}</span></div>`).join('')}</section>`:''}`},
reqs(){const l=myReqs(),a=l.filter(r=>['pending','suggested'].includes(r.status)),b=l.filter(r=>!a.includes(r));return`<div class="row sp"><h1>Coordination requests</h1><button class="btn k" data-a="book">${U.me==='md'?'New meeting':'Request a meeting'}</button></div><div class="two"><section class="card stack"><h2>Open</h2>${a.map(reqCard).join('')||say('calm',0,2,'Nothing waiting. Enjoy the quiet.')}</section><section class="card stack"><h2>Answered</h2>${b.map(reqCard).join('')||say('sleep',1,0,'Approved and declined requests appear here.')}</section></div>`},
settings(){const md=U.me==='md',sel=(k,l)=>`<select id="set-${k}" data-c="set" data-k="${k}" style="width:96px;flex:none" aria-label="${l}"><option value="0" ${S[k]?'':'selected'}>Off</option><option value="1" ${S[k]?'selected':''}>On</option></select>`,g=`<section class="card stack"><h2>Google Calendar and email</h2>${PV?'<p class="note p"><b>Preview.</b> Nothing is sent to Google and no email goes out.</p>':''}
<div class="row sp" style="flex-wrap:nowrap"><div><b style="font-weight:600">Google Calendar</b><p class="s">Google events count as busy time. Staff see only “Busy”. Co-owners you allow can read your titles, except events marked Private in Google. Confirmed meetings are added to Google Calendar with invitations.</p></div>${md?sel('gcal','Google Calendar'):`<b>${S.gcal?'On':'Off'}</b>`}</div>
<div class="row sp" style="flex-wrap:nowrap"><div><b style="font-weight:600">Email notices</b><p class="s">The MD gets an email for each new request. The person who asked gets one with the answer.</p></div>${md?sel('mail','Email notices'):`<b>${S.mail?'On':'Off'}</b>`}</div></section>`,rs=PV?`<section class="card row sp"><div><h2>Sample data</h2><p class="s">Changes in this preview are kept only in this browser.</p></div><button class="btn" data-a="reset">Reset the preview</button></section>`:'';
if(U.me!=='md')return`<h1>Settings</h1><p class="empty">Availability rules and booking rights can only be seen and changed by the MD.</p>${mypic()}${g}${dev()}${rs}`;
return`<h1>Settings</h1><div class="two" style="grid-template-columns:repeat(auto-fit,minmax(min(100%,400px),1fr))"><section class="card"><div class="row sp"><h2>Availability rules</h2><button class="btn" data-a="rule">Add rule</button></div><p class="s" style="margin:6px 0 10px">Staff can book inside office hours. Site walks open only to the project and construction managers. Blocked time shows as Busy.</p>
${S.rules.map(r=>`<div class="rule"><div><b style="font-weight:600">${h(r.label)}</b><br><span class="tag" style="background:${{office:'var(--open)',walk:'var(--blue)',block:'var(--peach)'}[r.kind]}">${{office:'Bookable',walk:'Site walk',block:'Private'}[r.kind]}</span></div><div>${T(r.s)}–${T(r.e)}<br><span class="s">${r.days.map(d=>DN[d]).join(', ')}</span></div><button class="btn" data-a="rule" data-id="${r.id}">Edit</button></div>`).join('')}
<div class="g2" style="margin-top:14px"><label class="f">Gap around meetings<select id="buf" data-c="buf">${[0,15,30].map(x=>`<option value="${x}" ${x==S.buffer?'selected':''}>${x} min</option>`).join('')}</select></label><label class="f">Instant bookings per day<select id="cap" data-c="cap">${[0,1,2,3,5].map(x=>`<option ${x==S.cap?'selected':''}>${x}</option>`).join('')}</select></label></div></section>
<section class="card"><h2>Booking rights</h2><p class="s" style="margin:6px 0 10px">The longest meeting each person can book without your approval.</p>${active().filter(p=>p!=='md').map(p=>`<div class="per">${av(p)}<label class="grow" for="in-${p}">${P[p][0]}</label><select id="in-${p}" data-c="inst" data-p="${p}" style="width:150px">${[[0,'Always ask me'],[15,'15 min'],[30,'30 min'],[60,'60 min'],[999,'Any length']].map(([v,n])=>`<option value="${v}" ${v==user(p).inst?'selected':''}>${n}</option>`).join('')}</select></div>`).join('')}<p class="note" style="margin-top:12px"><b>Our advice:</b> let short, routine syncs confirm themselves and review anything of 30 minutes or more. The daily limit stops small meetings from filling your day. It does not apply to people set to any length.</p></section></div><section class="card"><div class="row sp"><div><h2>People and access</h2><p class="s">People sign in with the email listed here. We send a code to it, so nobody needs a password.</p></div><button class="btn k" data-a="user">Add person</button></div>${S.users.map(u=>`<div class="per ${u.on?'':'offu'}">${av(u.id,46)}<div class="grow"><b style="font-weight:600">${h(u.name)}</b> ${u.on?'':'<span class="tag" style="background:#E9E4D8">Paused</span>'}${u.role==='owner'&&u.fam?'<span class="tag" style="background:var(--peach)">Sees family details</span>':''}<p class="s">${RO[u.role]} · ${u.co==='all'?'All companies':CO[u.co]}<br>${h(u.email)||'No email yet'}</p></div><button class="btn" data-a="user" data-id="${u.id}">Edit</button></div>`).join('')}<details><summary><b style="font-weight:600">What each role can see</b></summary>${Object.keys(RO).map(k=>`<div class="li" style="flex-wrap:wrap"><b style="width:180px;font-weight:600">${RO[k]}</b><span class="grow" style="min-width:200px">${RS[k]}</span></div>`).join('')}</details></section>${mypic()}${g}${dev()}${rs}`}};

/* ---------- render ---------- */
const render=()=>{const f=document.activeElement,k=f?.id?'#'+f.id:f?.dataset?.a?`[data-a="${f.dataset.a}"]${f.dataset.id!=null?`[data-id="${f.dataset.id}"]`:''}`:'';
tick();
const todo=S.reqs.filter(r=>U.me==='md'?r.status==='pending':r.by===U.me&&r.status==='suggested').length;
$('co').innerHTML=(owner(U.me)||user(U.me).co==='all'?[['all','All companies'],...Object.entries(CO)]:[[U.co,CO[U.co]]]).map(([i,n])=>`<option value="${i}" ${U.co===i?'selected':''}>${h(n)}</option>`).join('');$('co').disabled=!owner(U.me)&&user(U.me).co!=='all';
$('gc').innerHTML=`<i class="dot" style="background:${S.gcal?'#7FE0A8':'var(--peach)'}"></i>Google Calendar: ${S.gcal?'on':'off'}`;$('who').innerHTML=PV?`<label class="f">Preview as<select id="me" data-c="me">${PV.people().map(u=>`<option value="${u.id}" ${U.me===u.id?'selected':''}>${h(u.name)}</option>`).join('')}</select></label><label class="row" style="font-size:14px;gap:8px;min-height:44px"><input type="checkbox" id="pvoff" data-c="off" ${PV.off()?'checked':''}>Pretend to be offline</label>`:`<button class="row" style="flex-wrap:nowrap;width:100%;text-align:start" data-a="look" aria-label="Change your picture">${av(U.me)}<span><b style="font-weight:600">${P[U.me][0]}</b><br><span class="s">${P[U.me][1]}</span></span></button>`;
chip();$('nav').innerHTML=[['dash','Dashboard','Home'],['sched','Schedule','Schedule'],['proj','Projects and tasks','Projects'],['mine','Personal space','Personal'],['reqs','Requests','Requests'],['settings','Settings','Settings']].map(([i,l,s])=>`<button data-a="go" data-id="${i}" ${U.page===i?'aria-current="page"':''}>${ic(i)}<span class="lg">${l}</span><span class="sh">${s}</span>${i==='reqs'&&todo?`<i>${todo}</i>`:''}</button>`).join('');
const sx=['.gw2','.board'].map(q=>document.querySelector(q)?.scrollLeft||0);$('main').innerHTML=pg[U.page]();['.gw2','.board'].forEach((q,i)=>{const e=document.querySelector(q);if(e&&sx[i])e.scrollLeft=sx[i]});if(k&&!document.contains(f))document.querySelector(k)?.focus({preventScroll:true})};
const go=p=>{U.page=p;render();scrollTo(0,0)};

/* ---------- dialogs ---------- */
let dl=null;const opt=(l,v)=>l.map(([a,b])=>`<option value="${a}" ${String(a)===String(v)?'selected':''}>${h(b)}</option>`).join('');
const show=(name,arg,html,submit)=>{dl={name,arg,submit};$('dlg').innerHTML=`<form id="frm">${html}</form>`;if(!$('dlg').open)$('dlg').showModal()};
const foot=(ok,x='')=>`<p class="late" id="f-msg" role="alert"></p><div class="row sp"><div class="row"><button class="btn k" id="f-ok">${ok}</button><button type="button" class="btn" data-a="close">Cancel</button></div>${x}</div>`;
const dg={
task(a){const t=S.tasks.find(t=>t.id===a.id),me=U.me,gst=role(me)==='guest',pl=S.projects.filter(p=>!p.arch||p.id===t?.proj),sp=t?.space||a.sp||(gst||!pl.length?'work':'team'),ro=t&&!canEdit(t,me);if(a.id&&!t)return;const was=t&&copy(t);if(ro){show('task',a,`<h2>${h(t.title)}</h2><p>${P[t.who][0]}, ${ST[t.status]}, ${dueTxt(t)}</p>${t.note?`<p>${h(t.note)}</p>`:''}<button type="button" class="btn" data-a="close">Close</button>`,()=>{});return}
show('task',a,`<h2>${t?'Edit task':'New task'}</h2><label class="f">Task<input id="f-title" required maxlength="140" value="${h(t?.title)}"></label>
<label class="f">Where<select id="f-sp">${opt([...(!pl.length||(gst&&t?.space!=='team')?[]:[['team','Team project']]),['work','My own work (private)'],...(me==='md'?[['family','Family and kids (private)']]:[])],sp)}</select></label>
<div class="g2 t" id="f-team"><label class="f">Project<select id="f-proj">${opt(pl.map(p=>[p.id,p.name]),t?.proj||U.pf||projs()[0]?.id)}</select></label><label class="f">Assigned to<select id="f-who">${opt([[t?.who||me,'']],t?.who||me)}</select></label></div>
<label class="chk" id="f-shw"><input type="checkbox" id="f-share" ${t?.share?'checked':''}>Let the MD see this task</label>
<div class="g2"><label class="f">Status<select id="f-st">${opt(Object.entries(ST),t?.status||'todo')}</select></label><label class="f">Priority<select id="f-pri">${opt(['Normal','High','Urgent'].map(x=>[x,x]),t?.pri||'Normal')}</select></label></div>
<div class="g2"><label class="f">Start<input type="date" id="f-from" value="${t?.start||''}"></label><label class="f">Due<input type="date" id="f-due" value="${t?.due||''}"></label></div><div id="f-gan" class="stack"><label class="f">Starts after<select id="f-after">${opt([[t?.after||'','']],t?.after||'')}</select></label><label class="chk"><input type="checkbox" id="f-ms" ${t?.ms?'checked':''}>Milestone (one key date)</label></div><fieldset class="dp"><legend>Mood</legend><label><input type="radio" name="mood" id="m-none" value="" ${t?.mood?'':'checked'}><span>None</span></label>${Object.entries(MOOD).map(([m,n],i)=>`<label title="${n}"><input type="radio" name="mood" id="m-${m}" value="${m}" ${t?.mood===m?'checked':''} aria-label="${n}"><span>${dood({s:3,c:i%6,m},38)}</span></label>`).join('')}</fieldset><p class="late" id="f-err"></p><label class="f">Subtasks, one per line<textarea id="f-subs" rows="3">${h(t?.subs.map(s=>s.t).join('\n'))}</textarea></label><label class="f">Notes<textarea id="f-note" rows="2">${h(t?.note)}</textarea></label>${foot('Save task',t?`<button type="button" class="btn" data-a="delt" data-id="${t.id}">Delete</button>`:'')}`,
()=>{const s=$('f-sp').value,n={title:$('f-title').value.trim(),space:s,proj:s==='team'?$('f-proj').value:'',who:s==='team'?$('f-who').value:me,status:$('f-st').value,pri:$('f-pri').value,start:$('f-from').value,due:$('f-due').value,after:s==='team'?$('f-after').value:'',ms:s==='team'&&$('f-ms').checked,mood:document.querySelector('[name=mood]:checked')?.value||'',note:$('f-note').value.trim(),share:s==='work'&&me!=='md'&&$('f-share').checked,subs:$('f-subs').value.split('\n').map(x=>x.trim()).filter(Boolean).map(x=>({t:x,d:!!t?.subs.find(o=>o.t===x)?.d}))};if(!n.title)return'Please fill in the title.';return save('taskSave',t?{id:t.id,base:was,task:n}:{id:uid(),fresh:true,task:n},t?'Task saved':'Task added')});dg.sync()},
sync(){if(dl?.name==='task'&&$('f-sp')){const s=$('f-sp').value;$('f-team').style.display=$('f-gan').style.display=s==='team'?'':'none';const p=S.projects.find(p=>p.id===$('f-proj').value),fill=(i,l)=>{const e=$(i),v=e.value;e.innerHTML=opt(l,v)};if(p&&s==='team'){fill('f-who',S.users.filter(u=>(u.on||u.id===S.tasks.find(t=>t.id===dl.arg.id)?.who)&&Eng.seeProj(S,p,u.id)).map(u=>[u.id,u.name]));fill('f-after',[['','Nothing'],...S.tasks.filter(x=>x.proj===p.id&&x.id!==dl.arg.id).map(x=>[x.id,x.title])])}$('f-shw').style.display=s==='work'&&U.me!=='md'?'':'none'}if(dl?.name==='book')dg.slots();if(dl?.name==='user'){if($('f-famw'))$('f-famw').style.display=$('f-role').value==='owner'?'':'none'}},
book(a){const me=U.me,w=a.ps||(a.p&&a.p!=='md'?[a.p]:[]),others=active().filter(p=>p!=='md'&&p!==me);
show('book',a,`<h2>${me==='md'?'New meeting':'Meet the MD'}</h2><label class="f">What is it about?<input id="f-title" required maxlength="100"></label><fieldset style="border:0;padding:0;margin:0"><legend style="font-size:14px;font-weight:600;margin-bottom:6px">Who else joins?</legend><div class="row">${others.map(p=>`<label class="chk"><input type="checkbox" id="b-${p}" value="${p}" ${w.includes(p)?'checked':''}>${P[p][0]}</label>`).join('')}</div></fieldset>
<div class="g2"><label class="f">Length<select id="f-dur">${opt([15,30,45,60,90,120].map(x=>[x,x+' min']),a.dur||(role(me)==='hr'?15:30))}</select></label><label class="f">Date<input type="date" id="f-date" required min="${today()}" max="${S.to}" value="${a.d||nextSlots([...new Set(['md',me,...w])],30,me,1)[0]?.d||today()}"></label></div>
<label class="f">Start<select id="f-start" data-want="${a.s||''}"></select></label><label class="f">Note<textarea id="f-note" rows="2"></textarea></label><p class="note" id="f-info"></p>${foot(me==='md'?'Book meeting':'Send')}`,()=>{
const who=dg.people(),date=$('f-date').value,dur=+$('f-dur').value,s=+$('f-start').value,title=$('f-title').value.trim();if(!title||!$('f-start').value)return'Please choose a title and a time.';
return save('book',{title,who,date,s,dur,note:$('f-note').value.trim()},r=>me==='md'||r.state.reqs.find(q=>q.id===r.item)?.status==='confirmed'?'Meeting confirmed':'Request sent to the MD')});dg.slots()},
people:()=>[...new Set(['md',U.me,...[...document.querySelectorAll('#frm input[id^="b-"]:checked')].map(x=>x.value)])],
slots(){const e=$('f-start'),date=$('f-date').value,dur=+$('f-dur').value,l=date?starts(dg.people(),date,dur,U.me):[],w=e.value||e.dataset.want;e.innerHTML=l.length?opt(l.map(x=>[x,T(x)+'–'+T(x+dur)]),w):'<option value="">No shared time on this day</option>';const n=$('f-info'),ok=l.length&&instant(U.me,dur,date);$('f-ok').disabled=!l.length;n.className='note '+(ok?'ok':l.length?'':'p');
if(!l.length){const x=nextSlots(dg.people(),dur,U.me,1)[0];n.textContent=x?`Nobody shares ${dur} free minutes that day. The next opening is ${fd(x.d)} at ${T(x.s)}.`:'No shared time in the next three weeks.'}else n.textContent=ok?'This confirms right away.':'This goes to the MD to approve. The time is held until then.'},
alt(a){const r=S.reqs.find(r=>r.id===a.id),l=nextSlots(r.who,r.dur,r.by,12,r.id).filter(x=>!(x.d===r.date&&x.s===r.s));show('alt',a,`<h2>Suggest a new time</h2><p>${h(r.title)}, ${r.dur} min. These times are free for everyone invited.</p><label class="f">New time<select id="f-alt" required>${opt(l.map(x=>[x.d+'|'+x.s,fd(x.d)+', '+T(x.s)+'–'+T(x.s+r.dur)]),'')}</select></label>${foot('Send suggestion')}`,()=>{if(!$('f-alt').value)return'No free time found.';const[date,s]=$('f-alt').value.split('|');return save('suggest',{id:r.id,date,s:+s},'New time sent to '+P[r.by][0])})},
event(a){const e=S.events.find(e=>e.id===a.id);if(!e||seeEvent(e,U.me).masked)return;show('event',a,`<h2>${h(e.title)}</h2><p>${fd(e.date)}, ${T(e.s)}–${T(e.e)}<br>${names(e.who)}</p>${e.kind==='personal'?'<p class="note p">Private. Staff see only “Busy”. Co-owners you allow in Settings can read it.</p>':''}<div class="row sp"><button type="button" class="btn k" data-a="close">Close</button>${e.google?'<span class="s">From Google Calendar. Change it there.</span>':U.me==='md'&&e.who.includes('md')||e.by===U.me?`<button type="button" class="btn" data-a="dele" data-id="${e.id}">Cancel this event</button>`:''}</div>`,()=>{})},
status(){show('status',{},`<h2>${X.length?'Please check':Q.length?'Waiting to be sent':'Everything is saved'}</h2>${X.map(x=>`<div class="note p"><b>${h(x.t)}</b><br>${h(x.m)}${x.n?`<br><span class="s">Your notes: ${h(x.n)}</span>`:''}</div>`).join('')}${Q.length?`<p>${Q.length} change${Q.length>1?'s are':' is'} on this device and will be sent when there is internet.</p><ul style="margin:0;padding-left:20px">${Q.slice(0,12).map(o=>`<li>${h(o.t)}</li>`).join('')}</ul>`:''}<p class="s">Last update from the server: ${new Date(got).toLocaleString('en-GB',{weekday:'short',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})}</p><div class="row">${X.length?'<button type="button" class="btn k" data-a="seen">Got it</button>':'<button type="button" class="btn k" data-a="syncnow">Update now</button>'}<button type="button" class="btn" data-a="close">Close</button></div>`,()=>{})},
block(a){show('block',a,`<h2>Block time</h2><label class="f">Title<input id="f-title" required maxlength="100"></label><label class="f">Date<input type="date" id="f-date" required value="${today()}"></label><div class="g2"><label class="f">From<input type="time" id="f-s" required value="12:00"></label><label class="f">To<input type="time" id="f-e" required value="13:00"></label></div><p class="note p" id="f-err">Staff see only “Busy”. Co-owners you allow in Settings can read it.</p>${foot('Block time')}`,()=>{const s=M($('f-s').value),e=M($('f-e').value),date=$('f-date').value,title=$('f-title').value.trim();return save('block',{title,date,s,e},'Time blocked')})},
rule(a){const r=S.rules.find(r=>r.id===a.id);show('rule',a,`<h2>${r?'Edit rule':'Add rule'}</h2><label class="f">Name<input id="f-title" required maxlength="60" value="${h(r?.label)}"></label>${r?.kind==='office'?'':`<label class="f">Type<select id="f-kind">${opt([['block','Private, shows as Busy'],['walk','Site walk, for project and construction managers']],r?.kind)}</select></label>`}<div class="g2"><label class="f">From<input type="time" step="900" id="f-s" required value="${T(r?.s??720)}"></label><label class="f">To<input type="time" step="900" id="f-e" required value="${T(r?.e??780)}"></label></div><div class="row">${[1,2,3,4,5,6,0].map(d=>`<label class="chk"><input type="checkbox" id="w-${d}" value="${d}" ${(r?.days||[1,2,3,4,5]).includes(d)?'checked':''}>${DN[d]}</label>`).join('')}</div><p class="late" id="f-err"></p>${foot('Save rule',r&&r.kind!=='office'?`<button type="button" class="btn" data-a="delr" data-id="${r.id}">Delete</button>`:'')}`,()=>{const n={label:$('f-title').value.trim(),kind:$('f-kind')?.value||'office',s:M($('f-s').value),e:M($('f-e').value),days:[...document.querySelectorAll('#frm input[id^="w-"]:checked')].map(x=>+x.value)};return save('ruleSave',{id:r?.id,rule:n},'Rule saved')})},
user(a){const u=S.users.find(u=>u.id===a.id),md=u?.role==='md',d=u?.dood||{s:S.users.length%6,c:S.users.length%6,m:'happy'},used=u&&(S.tasks.some(t=>t.who===u.id)||S.events.some(e=>e.who.includes(u.id))||S.reqs.some(r=>r.who.includes(u.id))||S.projects.some(p=>p.lead===u.id));
show('user',a,`<div class="row" style="flex-wrap:nowrap">${u?av(u.id,76):dood(d,76)}<div><h2>${u?'Edit person':'Add person'}</h2>${u?`<button type="button" class="btn" style="margin-top:8px" data-a="look" data-id="${u.id}">Change picture</button>`:''}</div></div><label class="f">Name<input id="f-title" required maxlength="40" value="${h(u?.name)}"></label><label class="f">Email<input type="email" id="f-mail" value="${h(u?.email)}"></label>${md?'<label class="f">Changing your email? Type the new one again<input type="email" id="f-mail2" autocomplete="off"></label>':''}
${md?'':`<div class="g2 t"><label class="f">Role<select id="f-role">${opt(Object.entries(RO).filter(x=>x[0]!=='md'),u?.role||'staff')}</select></label><label class="f">Company<select id="f-uco">${opt([['all','All companies'],...Object.entries(CO)],u?.co||'resort')}</select></label></div><label class="f">Can book without asking<select id="f-inst">${opt([[0,'Always asks'],[15,'15 min'],[30,'30 min'],[60,'60 min'],[999,'Any length']],u?.inst||0)}</select></label><label class="chk" id="f-famw"><input type="checkbox" id="f-fam" ${!u||u.fam?'checked':''}>Sees details of your family time</label><label class="chk"><input type="checkbox" id="f-on" ${!u||u.on?'checked':''}>Can sign in</label>`}
<p class="late" id="f-err"></p>${foot('Save person',u&&!md&&!used?`<button type="button" class="btn" data-a="deluser" data-id="${u.id}">Remove</button>`:'')}`,()=>{
const n={name:$('f-title').value,email:$('f-mail').value,dood:d};if(!md)Object.assign(n,{role:$('f-role').value,co:$('f-uco').value,on:$('f-on').checked,fam:$('f-fam').checked,inst:+$('f-inst').value});return save('userSave',{id:u?.id,user:n,confirm:md?$('f-mail2').value.trim().toLowerCase():''},u?'Person saved':'Person added')});dg.sync()},
newp(a){const p=S.projects.find(p=>p.id===a.id),m=user(U.me),cs=owner(U.me)||m.co==='all'?Object.entries(CO):[[p?.co||m.co,CO[p?.co||m.co]]];show('newp',a,`<h2>${p?'Edit project':'New project'}</h2><label class="f">Name<input id="f-title" required maxlength="80" value="${h(p?.name)}"></label><div class="g2 t"><label class="f">Type<select id="f-cat">${opt(Object.entries(CL).map(([k,v])=>[k,v[1]]),p?.cat||'con')}</select></label><label class="f">Company<select id="f-co">${opt(cs,p?.co||(U.co==='all'?'resort':U.co))}</select></label></div><label class="f">Lead<select id="f-who">${opt(active().map(i=>[i,user(i).name]),p?.lead||U.me)}</select></label><label class="chk"><input type="checkbox" id="f-share" ${p?.shared?'checked':''}>Share with sister companies</label>${p?`<label class="chk"><input type="checkbox" id="f-arch" ${p.arch?'checked':''}>Archived (hidden from the lists)</label>`:''}${foot(p?'Save project':'Create project')}`,()=>{const co=$('f-co').value,arch=!!$('f-arch')?.checked;return save('projectSave',{id:p?.id,project:{name:$('f-title').value,cat:$('f-cat').value,co,lead:$('f-who').value,shared:$('f-share').checked,arch}},r=>{U.pf=arch?'':r.item;if(U.co!=='all'&&owner(U.me))U.co=co;render();return p?'Project saved':'Project created'})})}};

/* ---------- picture maker ---------- */
let L=null;
const TABS={skin:['Skin',null,'skin',SKIN],hair:['Hair','hair','hairc',HAIRC],face:['Face','face'],beard:['Facial hair','beard','hairc',HAIRC],wear:['Clothes','wear','wearc',WEARC],hat:['Hat','hat','hatc',WEARC],glasses:['Glasses','glasses'],extra:['Extras','extra'],pet:['Pet','pet'],back:['Background',null,'back',BACKC]};
const NAME={none:'None',buzz:'Buzz cut',short:'Short',side:'Side part',spiky:'Spiky',curly:'Curly',afro:'Afro',fringe:'Fringe',bob:'Bob',long:'Long',wavy:'Wavy',ponytail:'Ponytail',bun:'Bun',pigtails:'Pigtails',braid:'Braid',mohawk:'Mohawk',spikes:'Mega spikes',flame:'Flame',troll:'Troll',quiff:'Rock star',spacebuns:'Space buns',dreads:'Dreadlocks',sprout:'Sprout',tee:'T-shirt',stripes:'Stripes',shirt:'Shirt',polo:'Polo',suit:'Suit',hoodie:'Hoodie',vneck:'V-neck',dress:'Dress',collar:'Collar',resort:'Resort shirt',vest:'Safety vest',chef:'Chef',apron:'Apron',smile:'Smile',laugh:'Laugh',wink:'Wink',calm:'Calm',wow:'Wow',smirk:'Smirk',blush:'Blush',freckles:'Freckles',earrings:'Earrings',stubble:'Stubble',moustache:'Moustache',goatee:'Goatee',full:'Full beard',round:'Round',square:'Square',sun:'Sunglasses',cap:'Cap',beanie:'Beanie',sunhat:'Sun hat',helmet:'Helmet',scarf:'Headscarf',band:'Hair band',flower:'Flower',party:'Party hat',crown:'Crown',cat:'Cat',dog:'Dog',rabbit:'Rabbit',bird:'Bird',turtle:'Turtle',elephant:'Elephant',monkey:'Monkey',fish:'Fish',dragon:'Dragon',unicorn:'Unicorn',phoenix:'Phoenix',ninetails:'Nine-tailed fox',kraken:'Kraken',serpent:'Sea serpent',yeti:'Yeti',ghost:'Ghost'};
const swatch=(k,l,v)=>`<div class="row" style="gap:6px" role="group" aria-label="Color">${l.map((c,i)=>`<button type="button" class="sw" data-a="ls" data-id="${k}" data-n="${i}" aria-pressed="${v===i}" aria-label="${BLEND[c]?c[0].toUpperCase()+c.slice(1):`Color ${i+1}`}" style="background:${BLEND[c]?`linear-gradient(135deg,${BLEND[c]})`:c}"></button>`).join('')}</div>`;
const tile=(k,v,on,svg,name,n)=>`<button type="button" class="tile" data-a="ls" data-id="${k}" ${n?`data-n="${v}"`:`data-v="${v}"`} aria-pressed="${on}">${svg}<span>${name}</span></button>`;
const look=()=>{const f=document.activeElement?.dataset,k=f?.a&&$('dlg').contains(document.activeElement)?`[data-a="${f.a}"]${f.id?`[data-id="${f.id}"]`:''}${f.v?`[data-v="${f.v}"]`:''}${f.n?`[data-n="${f.n}"]`:''}`:'',sx=$('tabs')?.scrollLeft||0;
const seg=[['doodle','Doodle'],['person','Person'],['photo','Photo']].map(([i,n])=>`<button type="button" data-a="lk" data-id="${i}" aria-pressed="${L.k===i}">${n}</button>`).join('');let b='';
if(L.k==='doodle')b=`<div class="tiles">${DB.map((x,i)=>tile('s',i,L.s===i,dood({s:i,c:L.c,m:L.m},52),'Shape '+(i+1),1)).join('')}</div>${swatch('c',DC,L.c)}<div class="tiles">${FACES.map(m=>tile('m',m,L.m===m,dood({s:L.s,c:L.c,m},52),m[0].toUpperCase()+m.slice(1))).join('')}</div>`;
if(L.k==='person'){const[,p,c,l]=TABS[L.tab];b=`<div class="tabs" id="tabs">${Object.entries(TABS).map(([i,t])=>`<button type="button" data-a="lt" data-id="${i}" aria-pressed="${L.tab===i}">${t[0]}</button>`).join('')}</div>${c?swatch(c,l,L.a[c]):''}${p?`<div class="tiles">${LOOK[p].map(v=>tile(p,v,L.a[p]===v,Avatar.draw({...L.a,...(p==='hair'?{hat:'none'}:{}),[p]:v},68),NAME[v])).join('')}</div>`:''}`}
if(L.k==='photo')b=`<label class="f">Choose a photo<input type="file" id="ph-f" accept="image/*"></label>${L.img?`<canvas id="ph" width="320" height="320" aria-label="Your photo. Drag to move it."></canvas><label class="f">Zoom<input type="range" id="ph-z" min="1" max="4" step="0.01" value="${L.z}"></label><p class="s">Drag the photo to move it.</p>`:L.old?`<div style="display:grid;place-items:center">${pic({k:'photo'},160,L.old)}</div>`:''}<p class="s">Only a small square of it is saved, without the place or date stored in the photo.</p>`;
$('look').innerHTML=`<div class="row" style="flex-wrap:nowrap;gap:16px">${L.k==='photo'?'':L.k==='person'?Avatar.draw(L.a,120):dood(L,96)}<div class="grow stack" style="gap:10px"><div class="seg" role="group" aria-label="Kind of picture">${seg}</div>${L.k==='person'?'<button type="button" class="btn" data-a="lr">Surprise me</button>':''}</div></div>${b}`;
if($('tabs'))$('tabs').scrollLeft=sx;if(k)document.querySelector('#look '+k)?.focus({preventScroll:true});
if($('ph-f'))$('ph-f').onchange=async e=>{const f=e.target.files[0];if(!f)return;try{L.img=await createImageBitmap(f,{imageOrientation:'from-image'});L.z=1;L.x=L.y=.5;$('f-msg').textContent='';look()}catch(x){$('f-msg').textContent='This photo cannot be opened. Try a JPG or PNG.'}};
if($('ph')){const c=$('ph');let at=null;crop(c);$('ph-z').oninput=e=>{L.z=+e.target.value;crop(c)};c.onpointerdown=e=>{at=[e.clientX,e.clientY];c.setPointerCapture(e.pointerId)};c.onpointermove=e=>{if(!at)return;const w=c.getBoundingClientRect().width,m=Math.min(L.img.width,L.img.height)/L.z/w;L.x-=(e.clientX-at[0])*m/L.img.width;L.y-=(e.clientY-at[1])*m/L.img.height;at=[e.clientX,e.clientY];crop(c)};c.onpointerup=c.onpointercancel=()=>at=null}};
/* L.x, L.y: the middle of the square, as a part of the photo */
const crop=c=>{const i=L.img,m=Math.min(i.width,i.height)/L.z,g=c.getContext('2d'),lim=(v,s)=>Math.max(m/2/s,Math.min(1-m/2/s,v));L.x=lim(L.x,i.width);L.y=lim(L.y,i.height);g.fillStyle='#fff';g.fillRect(0,0,c.width,c.height);g.imageSmoothingQuality='high';g.drawImage(i,L.x*i.width-m/2,L.y*i.height-m/2,m,m,0,0,c.width,c.height)};
const shrink=()=>{const c=document.createElement('canvas');for(const n of [192,144,112]){c.width=c.height=n;crop(c);for(const q of [.85,.7,.55]){const s=c.toDataURL('image/jpeg',q);if(s.length<=30000)return s}}return''};
dg.look=a=>{const u=user(a.id||U.me),d=u.dood||{};L={s:d.s||0,c:d.c||0,m:d.m||'happy',k:d.k||'doodle',a:{...Object.fromEntries(Object.entries(LOOK).map(([k,l])=>[k,l[0]])),hair:'short',skin:1,hairc:0,wearc:2,hatc:3,back:0,...d.a},had:!!d.a,tab:'hair',old:PIX[pkey(u)]||'',img:null,z:1,x:.5,y:.5};
show('look',{id:a.id},`<h2>${u.id===U.me?'Your picture':'Picture of '+h(u.name)}</h2><div id="look" class="stack"></div>${foot('Save picture')}`,()=>{const p=L.k==='photo'&&L.img?shrink():'';if(L.k==='photo'&&!p&&!L.old)return'Choose a photo first.';return save('avatar',{id:u.id,dood:{s:L.s,c:L.c,m:L.m,k:L.k,...(L.k==='person'||L.had?{a:L.a}:{})},...(p?{pic:p}:{})},'Picture saved')});look()};
const close=()=>{$('dlg').close();dl=null};

/* ---------- actions ---------- */
const A={go:d=>go(d.id),task:d=>dg.task({...d}),book:d=>dg.book({...d}),bookj:()=>dg.book({d:U.ms.d,s:U.ms.s,dur:U.md,ps:U.mp}),event:d=>dg.event({...d}),block:()=>dg.block({}),rule:d=>dg.rule({...d}),user:d=>dg.user({...d}),deluser:d=>{close();done(send('userDel',{id:d.id}),'Person removed')},newp:d=>dg.newp({...d}),look:d=>dg.look({id:d.id}),lk:d=>{L.k=d.id;look()},lt:d=>{L.tab=d.id;look()},ls:d=>{const n=d.n===undefined?d.v:+d.n;if(L.k==='doodle')L[d.id]=n;else L.a[d.id]=n;look()},lr:()=>{const r=l=>l[Math.random()*l.length|0];for(const k in LOOK)L.a[k]=r(LOOK[k]);for(const k in TINTS)L.a[k]=Math.random()*TINTS[k]|0;if(Math.random()<.6)L.a.beard='none';if(Math.random()<.5)L.a.hat='none';look()},alt:d=>dg.alt({...d}),close,
mask:d=>{U.mask=!!d.id;render()},off:d=>{const n=U.n;U.off=+d.id?Math.max(-Math.floor(28/n),Math.min(Math.floor(gap(today(),S.to)/n)-1,U.off+ +d.id)):0;render()},mon:d=>{U.mon+=+d.id;render()},view:d=>{U.view=d.id;render()},zoom:d=>{U.z=d.id;render();const g=$('gw');if(g&&d.id!=='fit')g.scrollLeft=Math.max(0,Math.max(+g.querySelector('.nw').getAttribute('x1'),Math.min(...[...g.querySelectorAll('.gb,.gm')].map(b=>b.offsetLeft)))-60)},openp:d=>{U.pf=d.id;U.wf='';const x=S.tasks.filter(t=>t.proj===d.id&&t.due).map(t=>t.due).sort();U.view=x.length&&gap(x[0],x.at(-1))>60?'gantt':'board';go('proj')},minef:()=>{U.pf='';U.wf=U.me;go('proj')},pick:d=>{U.ms={d:d.d,s:+d.s};render()},
mv:d=>status(d.id,d.n,'Moved to '+ST[d.n]),
delt:d=>{close();quick('Task deleted','taskDel',{id:d.id,was:S.tasks.find(t=>t.id===d.id)?.rev})},delr:d=>{close();done(send('ruleDel',{id:d.id}),'Rule deleted')},
dele:d=>{close();done(send('cancel',{id:d.id}),'Event cancelled')},
ok:d=>done(send('approve',{id:d.id}),'Approved'),take:d=>done(send('accept',{id:d.id}),'New time confirmed'),no:d=>done(send('decline',{id:d.id}),'Request declined'),drop:d=>done(send('withdraw',{id:d.id}),'Request withdrawn'),
undo:()=>{if(undo){const u=undo;undo=null;takeBack(u)}},reset:()=>{PV.reset();begin()},retry:()=>begin(),reload:()=>location.reload(),
status:()=>dg.status({}),seen:()=>{X=[];LS.set('x',X);chip();dg.status({})},syncnow:()=>sync().then(e=>{if(!S)return;paint();if(e)toast(e);if(dl?.name==='status')dg.status({})}),
install:()=>{const e=ask;ask=null;e?.prompt();e?.userChoice.then(()=>S&&render())},
bye:()=>{const n=Q.length;show('bye',{},`<h2>Sign out</h2><p>${n?`<b>${n} change${n>1?'s have':' has'} not been sent yet and will be lost.</b> `:''}This removes your data from this device.</p><div class="row"><button type="button" class="btn k" data-a="bye1">Sign out here</button><button type="button" class="btn" data-a="bye2">Sign out on all devices</button><button type="button" class="btn" data-a="close">Cancel</button></div>`,()=>{})},
bye1:()=>{call('bye').catch(()=>{});wipe();door('',ASK)},bye2:()=>send('byeAll').then(r=>{if(!r.ok&&!r.out)return toast(r.error);wipe();door('',ASK)})};
/* one tap, one request: these wait until the running save is finished */
const WRITES=['ok','take','no','drop','dele','deluser','delr'];
addEventListener('click',e=>{const b=e.target.closest('[data-a]');if(!e.target.closest('.find'))$('hits').style.display='none';if(b&&!b.disabled){if(WRITES.includes(b.dataset.a)&&calls)toast('Still saving, one moment.');else A[b.dataset.a](b.dataset)}else if(e.target===$('dlg'))close()});
$('dlg').addEventListener('submit',e=>{e.preventDefault();const x=dl.submit(),b=$('f-ok'),tell=m=>{const e=$('f-msg');if(e)e.textContent=m};if(!x||x===true)return close();if(typeof x==='string')return tell(x);const t=b.textContent,cur=dl;b.disabled=true;b.textContent='Saving…';tell('');x.then(m=>{if(dl!==cur)return;if(m===true)close();else{b.disabled=false;b.textContent=t;tell(m);if(dl.name==='book')dg.slots()}})});$('dlg').addEventListener('change',()=>dg.sync());
const C={mdur:e=>{U.md=+e.value;render()},mp:e=>{U.mp=e.checked?[...U.mp,e.value]:U.mp.filter(p=>p!==e.value);render()},pf:e=>{U.pf=e.value;render()},wf:e=>{U.wf=e.value;render()},done:e=>status(e.value,e.checked?'done':'todo',e.checked?'Task done':'Task reopened'),sub:e=>{const[id,n]=e.value.split('|'),d=e.checked;quick('Subtask updated','taskSub',{id,n:+n,d,t:S.tasks.find(t=>t.id===id).subs[n].t})},set:e=>done(send('setting',{k:e.dataset.k,v:+e.value}),'Setting saved'),buf:e=>done(send('setting',{k:'buffer',v:+e.value}),'Rule saved'),cap:e=>done(send('setting',{k:'cap',v:+e.value}),'Rule saved'),inst:e=>done(send('inst',{id:e.dataset.p,v:+e.value}),'Booking rights saved'),off:e=>{PV.off(e.checked);chip();if(!e.checked)refresh()},me:e=>{PV.as(e.value);U.co='';U.mp=null;U.pf=U.wf='';U.mask=false;U.off=0;undo=null;$('toast').style.display='none';$('q').value='';$('hits').innerHTML='';begin()}};
addEventListener('change',e=>{const c=e.target.dataset?.c;if(c)C[c](e.target)});
$('co').onchange=e=>{U.co=e.target.value;U.pf='';render()};
$('q').oninput=e=>{const q=e.target.value.trim().toLowerCase(),b=$('hits');if(!q){b.style.display='none';return}const l=[...S.tasks.filter(t=>t.title.toLowerCase().includes(q)).map(t=>['task',t.id,t.title,t.space==='family'?'Family, private':t.space==='work'?'Personal work':S.projects.find(p=>p.id===t.proj)?.name]),...S.events.filter(v=>!seeEvent(v,U.me).masked&&v.title.toLowerCase().includes(q)).map(v=>['event',v.id,v.title,fd(v.date)+', '+T(v.s)])].slice(0,8);b.innerHTML=l.map(x=>`<button data-a="${x[0]}" data-id="${x[1]}">${h(x[2])}<br><span class="s">${h(x[3])}</span></button>`).join('')||'<p>No matches that you can see.</p>';b.style.display='block'};
let dragId;addEventListener('dragstart',e=>{dragId=e.target.closest?.('[data-t]')?.dataset.t});addEventListener('dragover',e=>{const l=e.target.closest?.('[data-lane]');document.querySelectorAll('.over').forEach(x=>x!==l&&x.classList.remove('over'));if(l&&dragId){e.preventDefault();l.classList.add('over')}});addEventListener('drop',e=>{const l=e.target.closest?.('[data-lane]');if(l&&dragId){e.preventDefault();const t=S.tasks.find(t=>t.id===dragId);if(t.status!==l.dataset.lane)A.mv({id:dragId,n:l.dataset.lane});else l.classList.remove('over')}dragId=null});
/* drag bars on the gantt with a mouse */
let gd=null,skip=0;addEventListener('pointerdown',e=>{const b=e.target.closest?.('[data-g]');if(!b||e.pointerType!=='mouse'||e.button)return;e.preventDefault();gd={b,id:b.dataset.g,x:e.clientX,end:e.target.tagName==='U',l:b.offsetLeft,w:b.offsetWidth,n:0}});
addEventListener('pointermove',e=>{if(!gd)return;gd.n=Math.round((e.clientX-gd.x)/G.px);const t=S.tasks.find(t=>t.id===gd.id);if(gd.end)gd.n=Math.max(gd.n,-gap(t.start||t.due,t.due));if(gd.end)gd.b.style.width=Math.max(8,gd.w+gd.n*G.px)+'px';else gd.b.style.left=gd.l+gd.n*G.px+'px';const l=gd.b.nextElementSibling;l.textContent=(gd.end?'':fd(add(t.start||t.due,gd.n),{day:'numeric',month:'short'})+' to ')+fd(add(t.due,gd.n),{day:'numeric',month:'short'});if(Math.abs(e.clientX-gd.x)>3)skip=1});
addEventListener('pointerup',()=>{if(!gd)return;const g=gd,sl=$('gw').scrollLeft;gd=null;if(g.n){shift(g.id,g.end?0:g.n,g.n);$('gw').scrollLeft=sl}setTimeout(()=>skip=0,0)});addEventListener('click',e=>{if(skip){e.stopPropagation();skip=0}},true);
let rw=innerWidth;addEventListener('resize',()=>{if(innerWidth!==rw){rw=innerWidth;render()}});

/* ---------- start ---------- */
const cover=()=>{S=null;$('app').hidden=true;$('cover').hidden=false;if(dl)close();clearTimeout(tm)};
const ASK='Type the email address the MD has for you. We will send a code to it.';
const door=(email,m,ticket)=>{cover();
$('cover').innerHTML=`${dood({s:1,c:5,m:'happy'},96)}<h1>${email?'Check your email':'Sign in to Domatrix'}</h1><p>${email?`If ${h(email)} is on the Domatrix list, an 8-digit code is on its way. It works for 10 minutes.`:h(m)}</p><form id="door" class="stack"><label class="f">${email?'Code<input id="d-in" inputmode="numeric" autocomplete="one-time-code" maxlength="9" required>':'Email<input id="d-in" type="email" autocomplete="email" maxlength="120" required>'}</label><p id="d-msg" class="s" role="alert"></p><button class="btn k" id="d-ok">${email?'Sign in':'Send me a code'}</button>${email?'<button type="button" class="btn" id="d-back">Use another email or get a new code</button>':''}</form>${email||home()||PV?'':`<p class="note">Install it first, then sign in from the new icon. ${steps()}</p>`}`;
$('d-in').focus();if(email)$('d-back').onclick=()=>door('',ASK);
$('door').onsubmit=e=>{e.preventDefault();const x=$('d-in').value.trim(),b=$('d-ok');b.disabled=true;$('d-msg').textContent='';load(1);call(email?'codeCheck':'codeSend',email?{ticket,code:x}:{email:x}).catch(()=>({error:'No answer from the server. Check your internet connection, then try again.'})).then(r=>{load(-1);if(r.ok&&email){LS.set('t',r.token);navigator.storage?.persist?.();return begin()}if(r.ok)return door(x,'',r.ticket);b.disabled=false;$('d-msg').textContent=r.error})}};
const fail=m=>{cover();$('cover').innerHTML=`${dood({s:1,c:5,m:'worry'},96)}<h1>Domatrix can’t open</h1><p>${h(m)}</p><button class="btn k" data-a="retry">Try again</button>`};
/* a copy older than this opens only after the server has answered, in case the device was lost */
const OLD=14*864e5;
const begin=async d=>{read();S=null;if(!token)return door('',ASK);const fresh=B&&Date.now()-got<OLD;
if(!fresh){const e=await sync();if(!token)return;if(e)return fail(B?'This device has been offline for more than 14 days. Connect to the internet to open Domatrix.':e);if(Q.length)refresh()}
if(d?.U)U={...U,...d.U};take();$('cover').hidden=true;$('app').hidden=false;render();if(S.warn)toast(S.warn);if(fresh)refresh();
if(d?.dl&&dg[d.dl.name]){dg[d.dl.name](d.dl.arg);const put=()=>d.vals?.forEach(([i,v])=>{const e=$(i);if(e)/checkbox|radio/.test(e.type)?e.checked=v:e.value=v});put();dg.sync();put()}};
/* see other people's changes: every two minutes, and when the app comes back to the front */
const idle=()=>S&&!document.hidden&&!dl&&!calls&&!gd;setInterval(()=>idle()&&refresh(),12e4);document.addEventListener('visibilitychange',()=>idle()&&Date.now()-got>3e4&&refresh());
addEventListener('online',()=>{wait=2e4;refresh()});addEventListener('offline',()=>{net='off';chip()});
/* the same app in another tab */
addEventListener('storage',e=>{if(!e.key?.startsWith(KEY())||calls)return;const had=token;read();if(token!==had)return begin();if(S&&B&&!dl)paint()});
/* opens without internet; a new version is fetched in the background */
if(!PV&&navigator.serviceWorker){const old=navigator.serviceWorker.controller;navigator.serviceWorker.register('sw.js',{updateViaCache:'none'}).then(r=>setInterval(()=>r.update().catch(()=>{}),36e5)).catch(e=>console.error(e));navigator.serviceWorker.addEventListener('controllerchange',()=>{if(old)toast('A new version of Domatrix is ready.',['reload','Reload'])})}
/* only the preview page has this: keeps an open form when a new preview is published */
const hot=window.claude?.hot;hot?.snapshot?.(()=>({U,dl:dl&&{name:dl.name,arg:dl.arg},vals:dl?[...document.querySelectorAll('#frm input,#frm select,#frm textarea')].map(e=>[e.id,/checkbox|radio/.test(e.type)?e.checked:e.value]):null}));
if(!PV&&top!==self)document.body.textContent='Please open Domatrix in its own window.';else if(hot?.ready)hot.ready(begin);else begin(hot?.data);
}
