// ==========================================================================
// Gutschein-Heftli – Frontend
// Kein Framework, nur ein kleiner DOM-Helfer und ein paar Views.
// ==========================================================================

const $app = document.getElementById('app');

const state = {
  user: null,
  newCount: 0,
  freshIds: new Set(), // Gutscheine, die in dieser Sitzung als neu angezeigt wurden
  inviteRequired: false,
  registrationOpen: true,
};

// --------------------------------------------------------------------------
// Inhalte
// --------------------------------------------------------------------------

const EMOJIS = ['🎁', '🍝', '🍕', '🍦', '☕', '🥐', '🧽', '🚗', '📺', '🎮', '🎬', '🤗', '💆', '🙌', '🏆', '📸', '🤫', '👂', '🛋️', '💤'];

const COLORS = [
  { id: 'peach', label: 'Pfirsich' },
  { id: 'mint', label: 'Minze' },
  { id: 'sky', label: 'Himmel' },
  { id: 'lemon', label: 'Zitrone' },
  { id: 'lilac', label: 'Flieder' },
  { id: 'rose', label: 'Rosa' },
];

// Für den 🎲-Knopf: zufällige Ideen
const IDEAS = [
  { t: 'Rückenkratzen deluxe', d: 'Mindestens 5 Minuten, inklusive der Stelle, an die man selbst nie rankommt.', f: 'Nicht gültig direkt nach dem Essen.', e: '🙌' },
  { t: 'Abwasch-Joker', d: 'Ich übernehme einmal deinen Abwasch. Komplett. Auch die Pfanne.', f: 'Angebrannte Lasagne-Formen ausgeschlossen.', e: '🧽' },
  { t: 'Herrschaft über die Fernbedienung', d: 'Einen ganzen Abend lang bestimmst du, was geschaut wird. Augenrollen ist verboten.', f: 'Maximal 3 Folgen Reality-TV am Stück.', e: '📺' },
  { t: 'Zmorge ans Bett', d: 'Kaffee, Gipfeli und gute Laune – serviert direkt ans Bett.', f: 'Bitte 24 Stunden im Voraus anmelden.', e: '🥐' },
  { t: 'Streit automatisch gewonnen', d: 'Du gewinnst den nächsten Streit. Egal, wer eigentlich recht hat.', f: 'Nicht anwendbar auf Streit über diesen Gutschein.', e: '🏆' },
  { t: 'Chauffeur-Service', d: 'Ich fahre dich einmal irgendwohin. Die Musik darfst du auch aussuchen.', f: 'Max. 50 km. Schlager nur gegen Aufpreis.', e: '🚗' },
  { t: 'Pasta à la Geschwister', d: 'Ich koche dir dein Lieblings-Pasta-Gericht. Mit Liebe und viel zu viel Parmesan.', f: 'Abwasch nicht inbegriffen.', e: '🍝' },
  { t: 'Peinliches Foto löschen', d: 'Ich lösche ein peinliches Foto von dir. Du darfst aussuchen, welches. Für immer.', f: 'Backups sind leider ausgenommen. 😇', e: '📸' },
  { t: 'Ein Tag ohne Kommentare', d: 'Einen Tag lang kommentiere ich deinen Kleidungsstil nicht. Nicht mal mit den Augenbrauen.', f: 'Socken in Sandalen sind ausgenommen.', e: '🤫' },
  { t: 'Glace nach Wahl', d: 'Eine Glace deiner Wahl, bezahlt von mir. Auch die teure.', f: 'Maximal 2 Kugeln. Okay, 3.', e: '🍦' },
  { t: 'Jammern ohne Ratschläge', d: 'Du darfst dich ausgiebig beklagen, ich nicke nur verständnisvoll und sage „voll“.', f: 'Dauer: bis der Tee kalt ist.', e: '👂' },
  { t: 'Gamen ohne Gemecker', d: 'Eine Runde Gamen, bei der ich ausnahmsweise nicht sage, dass du eh verlierst.', f: 'Ragequits werden trotzdem dokumentiert.', e: '🎮' },
  { t: 'Kinoabend, du wählst', d: 'Popcorn, Decke, Film deiner Wahl. Ich schlafe auch nicht ein. Versprochen.', f: 'Horrorfilme nur mit Händchenhalten.', e: '🎬' },
  { t: 'Nackenmassage', d: '10 Minuten Nackenmassage. Mit Öl, falls gewünscht.', f: 'Nicht kitzeln ist nicht garantiert.', e: '💆' },
];

// --------------------------------------------------------------------------
// Helfer
// --------------------------------------------------------------------------

/** Mini-Hyperscript: h('div', { class: 'x', onclick: fn }, 'Text', child) */
function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [key, val] of Object.entries(props || {})) {
    if (val == null || val === false) continue;
    if (key === 'class') el.className = val;
    else if (key === 'value') el.value = val;
    else if (key.startsWith('on') && typeof val === 'function') el.addEventListener(key.slice(2), val);
    else el.setAttribute(key, val === true ? '' : val);
  }
  for (const child of children.flat(Infinity)) {
    if (child == null || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

/** Wie el.replaceChildren(), ignoriert aber null/false (sonst stünde "null" im Text) */
function fill(el, ...children) {
  el.replaceChildren(...children.flat(Infinity).filter((c) => c != null && c !== false));
}

const NO_BACKEND = 'Der Server antwortet nicht richtig. Lokal: mit „npm run dev“ starten (VS Code Live Server reicht nicht). Online: Läuft der Worker?';

async function api(method, url, body) {
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
      credentials: 'same-origin',
    });
  } catch {
    throw new Error(NO_BACKEND);
  }
  let data = null;
  try { data = await res.json(); } catch { /* keine JSON-Antwort */ }
  // Keine JSON-Antwort → das ist nicht unser Backend (z. B. Live Server oder statisches Hosting)
  if (!data) throw new Error(NO_BACKEND);
  if (!res.ok) {
    if (res.status === 401 && state.user) {
      state.user = null;
      render();
    }
    throw new Error(data?.error || 'Da ist etwas schiefgelaufen. Probier es nochmal.');
  }
  return data;
}

function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** 'YYYY-MM-DD' → '31.12.2026' */
function fmtDate(ymd) {
  const [y, m, d] = ymd.split('-');
  return `${d}.${m}.${y}`;
}

function fmtDateTime(iso) {
  return new Date(iso).toLocaleString('de-CH', {
    day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}

function toast(message, type = 'ok') {
  document.querySelectorAll('.toast').forEach((t) => t.remove());
  const t = h('div', { class: `toast toast-${type}`, role: 'status' }, message);
  document.body.append(t);
  setTimeout(() => t.classList.add('out'), 2800);
  setTimeout(() => t.remove(), 3200);
}

function confirmDialog({ title, text, confirm = 'OK', cancel = 'Abbrechen', danger = false }) {
  return new Promise((resolve) => {
    const dlg = h('dialog', { class: 'dialog' },
      h('form', { method: 'dialog' },
        h('h2', {}, title),
        h('p', {}, text),
        h('div', { class: 'dialog-actions' },
          h('button', { value: 'cancel', class: 'btn btn-ghost' }, cancel),
          h('button', { value: 'ok', class: `btn ${danger ? 'btn-danger' : 'btn-accent'}`, autofocus: true }, confirm),
        ),
      ),
    );
    dlg.addEventListener('close', () => {
      resolve(dlg.returnValue === 'ok');
      dlg.remove();
    });
    document.body.append(dlg);
    dlg.showModal();
  });
}

function confetti(x, y) {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const colors = ['#ff7a59', '#ffd166', '#06d6a0', '#4ea8de', '#b388ff', '#ff8fab'];
  for (let i = 0; i < 46; i++) {
    const angle = Math.random() * Math.PI * 2;
    const dist = 70 + Math.random() * 140;
    const p = h('span', { class: 'confetti' });
    p.style.left = `${x}px`;
    p.style.top = `${y}px`;
    p.style.background = colors[i % colors.length];
    p.style.setProperty('--dx', `${Math.cos(angle) * dist}px`);
    p.style.setProperty('--dy', `${Math.sin(angle) * dist + 90}px`);
    p.style.setProperty('--r', `${Math.random() * 720 - 360}deg`);
    p.addEventListener('animationend', () => p.remove());
    document.body.append(p);
  }
}

function field(labelText, forId, ...content) {
  return h('div', { class: 'field' },
    forId ? h('label', { class: 'label', for: forId }, labelText) : h('span', { class: 'label' }, labelText),
    ...content,
  );
}

function sectionHead(title, sub) {
  return h('div', { class: 'section-head' }, h('h1', {}, title), sub ? h('p', { class: 'muted' }, sub) : null);
}

function emptyState(icon, title, text, action) {
  return h('div', { class: 'empty' },
    h('div', { class: 'empty-icon' }, icon),
    h('h2', {}, title),
    h('p', {}, text),
    action || null,
  );
}

// --------------------------------------------------------------------------
// Gutschein-Karte
// --------------------------------------------------------------------------

function usesInfo(v) {
  if (v.usesTotal === 0) return h('span', {}, '∞ unbegrenzt einlösbar');
  if (v.usesTotal === 1) return h('span', {}, 'einmal einlösbar');
  const dots = h('span', { class: 'dots', 'aria-hidden': 'true' });
  if (v.usesTotal <= 10) {
    for (let i = 0; i < v.usesTotal; i++) dots.append(h('i', { class: i < v.usesLeft ? 'full' : '' }));
  }
  return h('span', {}, v.usesTotal <= 10 ? dots : null, `${v.usesLeft} von ${v.usesTotal} übrig`);
}

function ticket(v, box, { preview = false } = {}) {
  const received = box === 'received';
  const done = v.status !== 'open';

  const actions = [];
  if (!preview && received && v.status === 'open') {
    actions.push(h('button', { class: 'btn btn-accent btn-small', onclick: (e) => redeem(v, e.currentTarget) }, 'Einlösen'));
  }
  if (!preview && !received) {
    if (v.status === 'open' && !v.hidden) {
      actions.push(h('button', { class: 'btn btn-outline btn-small', title: 'Ist schon passiert? Dann hier abhaken.', onclick: (e) => markRedeemed(v, e.currentTarget) }, '✓ Eingelöst'));
    }
    if (v.used > 0) {
      actions.push(h('button', { class: 'btn btn-outline btn-small', title: 'Letzte Einlösung rückgängig machen', onclick: () => undoRedeem(v) }, '↩ Rückgängig'));
    }
    actions.push(h('a', { class: 'btn btn-outline btn-small', href: `#/bearbeiten/${v.id}` }, 'Bearbeiten'));
    if (v.used === 0) {
      actions.push(h('button', { class: 'btn btn-outline btn-small', onclick: () => withdraw(v) }, 'Zurückziehen'));
    }
  }

  const markedBy = received ? ` · markiert von ${v.from.displayName}` : ' · von dir markiert';
  const shown = v.redemptions.slice(0, 3);
  const history = shown.length
    ? h('ul', { class: 'ticket-history' },
        shown.map((r) => h('li', {}, `eingelöst am ${fmtDateTime(r.at)}`, r.byIssuer ? markedBy : '')),
        v.redemptions.length > 3 ? h('li', {}, `… und ${v.redemptions.length - 3} weitere Male`) : null)
    : null;

  let validity = h('span', {}, 'unbefristet gültig');
  if (v.validUntil) {
    validity = h('span', {}, v.status === 'expired' ? 'abgelaufen am ' : 'gültig bis ', fmtDate(v.validUntil));
  }

  return h('article', { class: `ticket c-${v.color}${done ? ' is-done' : ''}` },
    h('div', { class: 'ticket-stub' },
      h('span', { class: 'ticket-emoji' }, v.emoji),
      h('span', { class: 'ticket-stub-label' }, 'Gutschein'),
    ),
    h('div', { class: 'ticket-body' },
      h('div', { class: 'ticket-meta' },
        h('span', {}, received ? 'von ' : 'für ', h('strong', {}, received ? v.from.displayName : v.to.displayName)),
        v.isNew && !done ? h('span', { class: 'badge-new' }, 'Neu!') : null,
        !received && v.hidden
          ? h('span', { class: 'badge-hidden', title: `${v.to.displayName} sieht diesen Gutschein erst ab ${fmtDate(v.visibleFrom)}` },
              '🔒 sichtbar ab ', fmtDate(v.visibleFrom))
          : null,
      ),
      h('h3', { class: 'ticket-title' }, v.title),
      v.description ? h('p', { class: 'ticket-desc' }, v.description) : null,
      v.finePrint ? h('p', { class: 'ticket-fine' }, '* ', v.finePrint) : null,
      h('div', { class: 'ticket-foot' },
        h('div', { class: 'ticket-facts' }, usesInfo(v), validity),
        actions.length ? h('div', { class: 'ticket-actions' }, actions) : null,
      ),
      history,
    ),
    v.status === 'redeemed' ? h('div', { class: 'stamp' }, 'Eingelöst') : null,
    v.status === 'expired' ? h('div', { class: 'stamp stamp-grey' }, 'Abgelaufen') : null,
  );
}

async function redeem(v, button) {
  const ok = await confirmDialog({
    title: 'Jetzt einlösen?',
    text: `„${v.title}“ wird eingelöst. ${v.from.displayName} sollte sich also langsam bereit machen. 😄`,
    confirm: 'Ja, einlösen!',
    cancel: 'Doch nicht',
  });
  if (!ok) return;
  try {
    await api('POST', `/api/vouchers/${v.id}/redeem`);
    const rect = button.getBoundingClientRect();
    confetti(rect.left + rect.width / 2, rect.top + rect.height / 2);
    toast(`Eingelöst! 🎉 ${v.from.displayName} bekommt eine Nachricht.`);
    render();
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function markRedeemed(v, button) {
  const ok = await confirmDialog({
    title: 'Als eingelöst markieren?',
    text: `Ist „${v.title}“ schon passiert? Dann wird er als eingelöst abgehakt und ${v.to.displayName} bekommt eine Nachricht.`,
    confirm: 'Ja, ist eingelöst',
    cancel: 'Abbrechen',
  });
  if (!ok) return;
  try {
    await api('POST', `/api/vouchers/${v.id}/redeem`);
    const rect = button.getBoundingClientRect();
    confetti(rect.left + rect.width / 2, rect.top + rect.height / 2);
    toast(`Abgehakt! ${v.to.displayName} sieht das beim nächsten Öffnen.`);
    render();
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function undoRedeem(v) {
  const last = v.redemptions[0];
  const ok = await confirmDialog({
    title: 'Einlösung rückgängig machen?',
    text: `Die letzte Einlösung von „${v.title}“${last ? ` (${fmtDateTime(last.at)})` : ''} wird gelöscht. Der Gutschein ist danach wieder einlösbar.`,
    confirm: 'Rückgängig machen',
    cancel: 'Abbrechen',
  });
  if (!ok) return;
  try {
    await api('DELETE', `/api/vouchers/${v.id}/redemptions/last`);
    toast('Rückgängig gemacht. ↩');
    render();
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function withdraw(v) {
  const ok = await confirmDialog({
    title: 'Gutschein zurückziehen?',
    text: `„${v.title}“ für ${v.to.displayName} wird gelöscht. Ganz schön frech, aber okay.`,
    confirm: 'Zurückziehen',
    cancel: 'Behalten',
    danger: true,
  });
  if (!ok) return;
  try {
    await api('DELETE', `/api/vouchers/${v.id}`);
    toast('Gutschein zurückgezogen. Niemand hat etwas gesehen. 🫣');
    render();
  } catch (err) {
    toast(err.message, 'error');
  }
}

// --------------------------------------------------------------------------
// Views
// --------------------------------------------------------------------------

async function viewReceived(main) {
  const { vouchers } = await api('GET', '/api/vouchers?box=received');
  state.newCount = 0;
  updateBadge();

  // Der Server merkt sich beim Laden, dass die Gutscheine angeschaut wurden.
  // Damit "Neu!" nicht gleich beim nächsten Neuzeichnen (z. B. nach dem Einlösen)
  // verschwindet, bleibt es bis zum Neuladen der Seite stehen.
  for (const v of vouchers) {
    if (v.isNew) state.freshIds.add(v.id);
    v.isNew = state.freshIds.has(v.id);
  }

  const open = vouchers.filter((v) => v.status === 'open');
  const done = vouchers.filter((v) => v.status !== 'open');

  let sub = '';
  if (open.length === 1) sub = 'Ein offener Gutschein wartet darauf, eingelöst zu werden.';
  else if (open.length > 1) sub = `${open.length} offene Gutscheine – lös sie ein, bevor jemand kalte Füsse kriegt.`;

  fill(main, 
    sectionHead('Deine Gutscheine', sub),
    open.length
      ? h('div', { class: 'ticket-grid' }, open.map((v) => ticket(v, 'received')))
      : emptyState('📭', 'Gerade keine offenen Gutscheine.', 'Vielleicht mal ein paar subtile Andeutungen machen? 😏'),
    done.length ? h('h2', { class: 'subhead' }, 'Schon eingelöst & abgelaufen') : null,
    done.length ? h('div', { class: 'ticket-grid' }, done.map((v) => ticket(v, 'received'))) : null,
  );
}

async function viewSent(main) {
  const { vouchers } = await api('GET', '/api/vouchers?box=sent');
  const open = vouchers.filter((v) => v.status === 'open');
  const done = vouchers.filter((v) => v.status !== 'open');

  fill(main, 
    sectionHead('Verschenkte Gutscheine', vouchers.length ? 'Hier siehst du, was du versprochen hast – und was schon eingefordert wurde.' : ''),
    vouchers.length === 0
      ? emptyState('🎁', 'Du hast noch nichts verschenkt.', 'Höchste Zeit für einen wunderbar unnötigen Gutschein.',
          h('a', { class: 'btn btn-accent', href: '#/neu' }, '+ Ersten Gutschein erstellen'))
      : null,
    open.length ? h('div', { class: 'ticket-grid' }, open.map((v) => ticket(v, 'sent'))) : null,
    done.length ? h('h2', { class: 'subhead' }, 'Eingelöst & abgelaufen') : null,
    done.length ? h('div', { class: 'ticket-grid' }, done.map((v) => ticket(v, 'sent'))) : null,
  );
}

async function viewCreate(main, editId = null) {
  const [{ users }, existing] = await Promise.all([
    api('GET', '/api/users'),
    editId ? api('GET', `/api/vouchers/${editId}`).then((r) => r.voucher) : null,
  ]);
  const editing = !!existing;

  if (!users.length && !editing) {
    fill(main, 
      sectionHead('Neuer Gutschein'),
      emptyState('🫥', 'Noch niemand zum Beschenken da.',
        'Schick den Link an die Person, der du Gutscheine schenken willst. Sobald sie sich registriert hat, kannst du loslegen.'),
    );
    return;
  }

  const d = editing
    ? {
        toUserId: String(existing.to.id),
        title: existing.title,
        description: existing.description,
        finePrint: existing.finePrint,
        emoji: existing.emoji,
        color: existing.color,
        usesTotal: String(existing.usesTotal || 1),
        unlimited: existing.usesTotal === 0,
        validUntil: existing.validUntil || '',
        visibleFrom: existing.visibleFrom || '',
      }
    : {
        toUserId: String(users[0].id),
        title: '',
        description: '',
        finePrint: '',
        emoji: '🎁',
        color: 'peach',
        usesTotal: '1',
        unlimited: false,
        validUntil: '',
        visibleFrom: '',
      };
  const recipient = () => (editing ? existing.to : users.find((u) => String(u.id) === d.toUserId));
  // Schon gesehen oder eingelöst → nachträglich verstecken geht nicht mehr
  const surpriseLocked = editing && !existing.hidden && (existing.seen || existing.used > 0);
  // Beim Bearbeiten darf ein unverändertes Datum in der Vergangenheit liegen
  const minDate = (val) => (val && val < todayStr() ? val : todayStr());

  // Live-Vorschau
  const preview = h('div');
  function refresh() {
    const total = d.unlimited ? 0 : Math.min(99, Math.max(1, parseInt(d.usesTotal, 10) || 1));
    const used = editing ? existing.used : 0;
    preview.replaceChildren(ticket({
      from: { displayName: state.user.displayName },
      to: { displayName: recipient()?.displayName ?? '…' },
      title: d.title.trim() || 'Dein Gutschein-Titel',
      description: d.description.trim() || 'Hier steht, worum es geht. Je absurder, desto besser.',
      finePrint: d.finePrint.trim(),
      emoji: d.emoji,
      color: d.color,
      usesTotal: total,
      usesLeft: total ? Math.max(0, total - used) : null,
      used,
      validUntil: d.validUntil || null,
      visibleFrom: d.visibleFrom || null,
      hidden: !!d.visibleFrom && d.visibleFrom > todayStr(),
      status: total && used >= total ? 'redeemed' : 'open',
      redemptions: [],
    }, 'sent', { preview: true }));
    surpriseHint.textContent = surpriseLocked
      ? `${recipient().displayName} hat den Gutschein schon gesehen, verstecken geht nicht mehr.`
      : `Bis zu diesem Tag sieht ${recipient()?.displayName ?? 'die beschenkte Person'} den Gutschein nicht. Ideal für Geburtstage. 🎂`;
  }
  const bind = (key) => (e) => { d[key] = e.target.value; refresh(); };

  // Felder
  const to = h('select', { id: 'f-to', onchange: bind('toUserId'), disabled: editing },
    editing
      ? h('option', { value: d.toUserId }, existing.to.displayName)
      : users.map((u) => h('option', { value: String(u.id) }, `${u.displayName} (@${u.username})`)));
  to.value = d.toUserId;

  const title = h('input', { id: 'f-title', maxlength: '80', required: true, autocomplete: 'off', placeholder: 'z. B. Einmal Rückenkratzen deluxe', value: d.title, oninput: bind('title') });
  const desc = h('textarea', { id: 'f-desc', maxlength: '600', rows: '4', placeholder: 'Was genau bekommt man? Details, Bedingungen, Drama …', value: d.description, oninput: bind('description') });
  const fine = h('input', { id: 'f-fine', maxlength: '200', autocomplete: 'off', placeholder: 'z. B. Nicht gültig an Montagen.', value: d.finePrint, oninput: bind('finePrint') });

  const emojiCustom = h('input', {
    class: 'emoji-custom', maxlength: '8', placeholder: 'eigenes', 'aria-label': 'Eigenes Emoji',
    oninput: (e) => { const val = e.target.value.trim(); if (val) setEmoji(val, true); },
  });
  const emojiButtons = EMOJIS.map((e) => h('button', { type: 'button', class: 'emoji-btn', 'aria-label': e, onclick: () => setEmoji(e) }, e));
  function setEmoji(e, fromCustom = false) {
    d.emoji = e;
    emojiButtons.forEach((b) => b.classList.toggle('active', b.textContent === e));
    if (!fromCustom) emojiCustom.value = '';
    refresh();
  }

  const swatches = COLORS.map((c) => h('button', { type: 'button', class: `swatch c-${c.id}`, title: c.label, 'aria-label': c.label, onclick: () => setColor(c.id) }));
  function setColor(id) {
    d.color = id;
    swatches.forEach((s, i) => {
      s.classList.toggle('active', COLORS[i].id === id);
      s.setAttribute('aria-pressed', String(COLORS[i].id === id));
    });
    refresh();
  }

  // Beim Bearbeiten nicht weniger Einlösungen erlauben als schon passiert sind
  const minUses = String(Math.max(1, editing ? existing.used : 1));
  const uses = h('input', { id: 'f-uses', type: 'number', min: minUses, max: '99', value: d.usesTotal, inputmode: 'numeric', disabled: d.unlimited, oninput: bind('usesTotal') });
  const unlimited = h('input', { type: 'checkbox', checked: d.unlimited, onchange: (e) => { d.unlimited = e.target.checked; uses.disabled = d.unlimited; refresh(); } });
  const until = h('input', { id: 'f-until', type: 'date', min: minDate(d.validUntil), value: d.validUntil, oninput: bind('validUntil') });
  const surpriseHint = h('span', { class: 'hint' });
  const visibleFrom = h('input', {
    id: 'f-visible', type: 'date', min: minDate(d.visibleFrom), value: d.visibleFrom, disabled: surpriseLocked,
    oninput: (e) => {
      d.visibleFrom = e.target.value;
      // Ablaufen kann er frühestens an dem Tag, an dem er sichtbar wird
      until.min = d.visibleFrom && d.visibleFrom > todayStr() ? d.visibleFrom : todayStr();
      refresh();
    },
  });

  let lastIdea = -1;
  function randomIdea() {
    let i;
    do { i = Math.floor(Math.random() * IDEAS.length); } while (i === lastIdea);
    lastIdea = i;
    const idea = IDEAS[i];
    title.value = d.title = idea.t;
    desc.value = d.description = idea.d;
    fine.value = d.finePrint = idea.f;
    setEmoji(idea.e);
  }

  const error = h('p', { class: 'form-error', role: 'alert' });
  const submit = h('button', { type: 'submit', class: 'btn btn-accent btn-big' }, editing ? 'Änderungen speichern' : 'Gutschein verschenken 🎁');

  async function onSubmit(e) {
    e.preventDefault();
    error.textContent = '';
    submit.disabled = true;
    try {
      await api(editing ? 'PUT' : 'POST', editing ? `/api/vouchers/${existing.id}` : '/api/vouchers', {
        toUserId: Number(d.toUserId),
        title: d.title,
        description: d.description,
        finePrint: d.finePrint,
        emoji: d.emoji,
        color: d.color,
        usesTotal: d.unlimited ? 0 : parseInt(d.usesTotal, 10),
        validUntil: d.validUntil || null,
        visibleFrom: d.visibleFrom || null,
      });
      const name = recipient().displayName;
      if (editing) toast('Gespeichert. ✨');
      else toast(d.visibleFrom && d.visibleFrom > todayStr()
        ? `Psst … ${name} sieht den Gutschein ab ${fmtDate(d.visibleFrom)}. 🤫`
        : `Gutschein an ${name} verschickt! 🎉`);
      location.hash = '#/gesendet';
    } catch (err) {
      error.textContent = err.message;
      submit.disabled = false;
    }
  }

  const form = h('form', { class: 'card', onsubmit: onSubmit },
    field('Für wen?', 'f-to', to),
    field('Titel', 'f-title',
      h('div', { class: 'title-row' },
        title,
        h('button', { type: 'button', class: 'btn btn-small', title: 'Zufällige Idee einfüllen', onclick: randomIdea }, '🎲 Idee'))),
    field('Beschreibung', 'f-desc', desc),
    field(['Kleingedrucktes ', h('span', { class: 'optional' }, '(optional)')], 'f-fine', fine),
    field('Emoji', null, h('div', { class: 'emoji-grid' }, emojiButtons, emojiCustom)),
    field('Farbe', null, h('div', { class: 'swatches' }, swatches)),
    h('div', { class: 'form-grid-2' },
      field('Wie oft einlösbar?', 'f-uses',
        h('div', { class: 'row' }, uses, h('label', { class: 'check' }, unlimited, 'unbegrenzt'))),
      field(['Gültig bis ', h('span', { class: 'optional' }, '(optional)')], 'f-until', until)),
    field(['🤫 Überraschung: sichtbar ab ', h('span', { class: 'optional' }, '(optional)')], 'f-visible', visibleFrom, surpriseHint),
    error,
    h('div', { class: 'form-actions' },
      submit,
      editing ? h('a', { class: 'btn btn-ghost', href: '#/gesendet' }, 'Abbrechen') : null),
  );

  if (EMOJIS.includes(d.emoji)) setEmoji(d.emoji);
  else { emojiCustom.value = d.emoji; setEmoji(d.emoji, true); }
  setColor(d.color);

  fill(main,
    editing
      ? sectionHead('Gutschein bearbeiten', `Für ${existing.to.displayName}${existing.used ? ` · schon ${existing.used}-mal eingelöst` : ''}`)
      : sectionHead('Neuer Gutschein', 'Je unnötiger, desto besser.'),
    h('div', { class: 'create-layout' },
      form,
      h('aside', { class: 'preview-col' },
        h('div', { class: 'preview-label' }, 'Vorschau'),
        preview,
        h('p', { class: 'preview-note muted' }, 'So sieht der Gutschein für die beschenkte Person aus.'))),
  );
}

async function viewSettings(main) {
  // --- Anzeigename ---
  const nameInput = h('input', { id: 's-name', maxlength: '40', required: true, value: state.user.displayName, autocomplete: 'nickname' });
  const nameError = h('p', { class: 'form-error', role: 'alert' });
  const nameSubmit = h('button', { type: 'submit', class: 'btn btn-accent' }, 'Speichern');

  async function saveName(e) {
    e.preventDefault();
    nameError.textContent = '';
    nameSubmit.disabled = true;
    try {
      const { user } = await api('PATCH', '/api/account', { displayName: nameInput.value });
      state.user = user;
      toast('Anzeigename gespeichert. ✨');
      render();
    } catch (err) {
      nameError.textContent = err.message;
      nameSubmit.disabled = false;
    }
  }

  // --- Passwort ---
  const current = h('input', { id: 's-pw-current', type: 'password', required: true, autocomplete: 'current-password' });
  const next = h('input', { id: 's-pw-new', type: 'password', required: true, minlength: '6', autocomplete: 'new-password' });
  const repeat = h('input', { id: 's-pw-repeat', type: 'password', required: true, autocomplete: 'new-password' });
  const pwError = h('p', { class: 'form-error', role: 'alert' });
  const pwSubmit = h('button', { type: 'submit', class: 'btn btn-accent' }, 'Passwort ändern');

  async function savePassword(e) {
    e.preventDefault();
    pwError.textContent = '';
    if (next.value !== repeat.value) {
      pwError.textContent = 'Die zwei neuen Passwörter sind nicht gleich.';
      return;
    }
    pwSubmit.disabled = true;
    try {
      await api('POST', '/api/account/password', { currentPassword: current.value, newPassword: next.value });
      current.value = next.value = repeat.value = '';
      toast('Passwort geändert. 🔐');
    } catch (err) {
      pwError.textContent = err.message;
    }
    pwSubmit.disabled = false;
  }

  fill(main,
    sectionHead('Einstellungen', `Angemeldet als @${state.user.username}`),
    h('div', { class: 'settings-grid' },
      h('form', { class: 'card', onsubmit: saveName },
        h('h2', { class: 'card-title' }, 'Anzeigename'),
        field('So sehen dich die anderen', 's-name', nameInput),
        nameError,
        nameSubmit),
      h('form', { class: 'card', onsubmit: savePassword },
        h('h2', { class: 'card-title' }, 'Passwort ändern'),
        field('Aktuelles Passwort', 's-pw-current', current),
        field('Neues Passwort', 's-pw-new', next, h('span', { class: 'hint' }, 'Mindestens 6 Zeichen.')),
        field('Neues Passwort wiederholen', 's-pw-repeat', repeat),
        pwError,
        pwSubmit,
        h('p', { class: 'hint card-note' }, 'Andere Geräte, auf denen du angemeldet bist, werden dabei abgemeldet.'))),
  );
}

// --------------------------------------------------------------------------
// Login / Registrierung
// --------------------------------------------------------------------------

const SAMPLE_A = {
  from: { displayName: 'deiner Schwester' }, to: { displayName: '' },
  title: 'Abwasch-Joker', description: 'Ich übernehme einmal deinen Abwasch. Komplett. Auch die Pfanne.',
  finePrint: 'Angebrannte Lasagne-Formen ausgeschlossen.', emoji: '🧽', color: 'mint',
  usesTotal: 3, usesLeft: 2, used: 1, validUntil: null, status: 'open', isNew: true, redemptions: [],
};
const SAMPLE_B = {
  from: { displayName: 'Mami' }, to: { displayName: '' },
  title: 'Streit automatisch gewonnen', description: 'Du gewinnst den nächsten Streit. Egal, wer eigentlich recht hat.',
  finePrint: '', emoji: '🏆', color: 'lemon',
  usesTotal: 1, usesLeft: 0, used: 1, validUntil: null, status: 'redeemed', redemptions: [],
};

function renderAuth() {
  let mode = 'login';

  const username = h('input', { id: 'a-user', autocomplete: 'username', autocapitalize: 'none', spellcheck: 'false', required: true, maxlength: '30' });
  const displayName = h('input', { id: 'a-name', autocomplete: 'nickname', maxlength: '40', placeholder: 'So sehen dich die anderen' });
  const password = h('input', { id: 'a-pw', type: 'password', required: true, autocomplete: 'current-password' });
  const invite = h('input', { id: 'a-invite', autocomplete: 'off' });

  const nameField = field(['Anzeigename ', h('span', { class: 'optional' }, '(optional)')], 'a-name', displayName);
  const inviteField = field('Einladungscode', 'a-invite', invite, h('span', { class: 'hint' }, 'Hast du von der Person bekommen, die die Seite betreibt.'));
  const pwHint = h('span', { class: 'hint' }, 'Mindestens 6 Zeichen.');

  const heading = h('h2');
  const forgot = h('p', { class: 'hint auth-note' }, 'Passwort vergessen? Die Person, die die Seite betreibt, kann es zurücksetzen.');
  const error = h('p', { class: 'form-error', role: 'alert' });
  const submit = h('button', { type: 'submit', class: 'btn btn-accent btn-big btn-block' });
  const segLogin = h('button', { type: 'button', onclick: () => setMode('login') }, 'Anmelden');
  const segRegister = h('button', { type: 'button', onclick: () => setMode('register') }, 'Registrieren');

  function setMode(m) {
    mode = m;
    const reg = m === 'register';
    error.textContent = '';
    segLogin.classList.toggle('active', !reg);
    segRegister.classList.toggle('active', reg);
    nameField.hidden = !reg;
    pwHint.hidden = !reg;
    forgot.hidden = reg;
    inviteField.hidden = !reg || !state.inviteRequired;
    invite.required = !inviteField.hidden;
    password.autocomplete = reg ? 'new-password' : 'current-password';
    heading.textContent = reg ? 'Neues Konto' : 'Willkommen zurück!';
    submit.textContent = reg ? 'Konto erstellen' : 'Einloggen';
  }

  async function onSubmit(e) {
    e.preventDefault();
    error.textContent = '';
    submit.disabled = true;
    try {
      const data = mode === 'login'
        ? await api('POST', '/api/login', { username: username.value, password: password.value })
        : await api('POST', '/api/register', {
            username: username.value, displayName: displayName.value, password: password.value, inviteCode: invite.value,
          });
      state.user = data.user;
      state.newCount = data.newCount || 0;
      render();
      checkNotifications();
    } catch (err) {
      error.textContent = err.message;
      submit.disabled = false;
    }
  }

  setMode('login');

  fill($app, 
    h('div', { class: 'auth' },
      h('section', { class: 'hero' },
        h('div', { class: 'brand' }, h('span', { class: 'brand-icon' }, '🎟️'), 'Gutschein-Heftli'),
        h('h1', {}, 'Gutscheine, die man ', h('span', { class: 'marker' }, 'wirklich'), ' einlöst.'),
        h('div', { class: 'hero-tickets', 'aria-hidden': 'true' },
          ticket(SAMPLE_A, 'received', { preview: true }),
          ticket(SAMPLE_B, 'received', { preview: true }))),
      h('form', { class: 'card auth-card', onsubmit: onSubmit },
        // Ist die Registrierung geschlossen, gibt es nur das Login
        state.registrationOpen ? h('div', { class: 'seg' }, segLogin, segRegister) : null,
        heading,
        field('Benutzername', 'a-user', username),
        nameField,
        field('Passwort', 'a-pw', password, pwHint),
        inviteField,
        error,
        submit,
        forgot)),
  );
}

// --------------------------------------------------------------------------
// Shell & Routing
// --------------------------------------------------------------------------

const ROUTES = {
  '': { view: viewReceived, label: 'Für mich' },
  gesendet: { view: viewSent, label: 'Von mir' },
  neu: { view: viewCreate },
  einstellungen: { view: viewSettings },
  bearbeiten: { view: (main) => viewCreate(main, Number(routeParam()) || null) },
};

const routeParts = () => location.hash.replace(/^#\/?/, '').split('/');
const currentRoute = () => {
  const r = routeParts()[0];
  return r in ROUTES ? r : '';
};
const routeParam = () => routeParts()[1];

async function logout() {
  try { await api('POST', '/api/logout'); } catch { /* egal */ }
  state.user = null;
  state.newCount = 0;
  state.freshIds.clear();
  history.replaceState(null, '', location.pathname);
  render();
}

/** Zahl neben "Für mich" auf den aktuellen Stand bringen */
function updateBadge() {
  const tab = document.getElementById('tab-received');
  if (!tab) return;
  tab.querySelector('.tab-badge')?.remove();
  if (state.newCount > 0) {
    tab.append(h('span', { class: 'tab-badge', 'aria-label': `${state.newCount} neu` }, state.newCount));
  }
}

/**
 * Popup "X hat Y eingelöst" – für alles, was die andere Person seit dem letzten
 * Besuch eingelöst bzw. als eingelöst markiert hat.
 */
let notifying = false;
async function checkNotifications() {
  if (!state.user || notifying || document.querySelector('dialog[open]')) return;
  notifying = true;
  try {
    const { notifications: list } = await api('GET', '/api/notifications');
    if (!list.length || document.querySelector('dialog[open]')) return;

    const items = list.map((n) => h('li', { class: 'notif' },
      h('span', { class: 'notif-emoji' }, n.emoji),
      h('div', {},
        h('div', {}, h('strong', {}, n.byName),
          n.byIssuer ? ' hat „' : ' hat „', h('strong', {}, n.title),
          n.byIssuer ? '“ als eingelöst markiert.' : '“ eingelöst.'),
        h('div', { class: 'hint' }, fmtDateTime(n.at), n.byIssuer ? '' : ' · Zeit zu liefern! 😄'))));

    const dlg = h('dialog', { class: 'dialog' },
      h('form', { method: 'dialog' },
        h('h2', {}, list.length === 1 ? '🎉 Eingelöst!' : `🎉 ${list.length}× eingelöst!`),
        h('ul', { class: 'notif-list' }, items),
        h('div', { class: 'dialog-actions' },
          h('button', { value: 'ok', class: 'btn btn-accent', autofocus: true }, 'Alles klar 👍'))));
    const closed = new Promise((resolve) => dlg.addEventListener('close', resolve, { once: true }));
    document.body.append(dlg);
    dlg.showModal();
    confetti(window.innerWidth / 2, window.innerHeight / 3);
    await closed;
    dlg.remove();

    await api('POST', '/api/notifications/ack', { ids: list.map((n) => n.id) });
    // Aktuelle Ansicht auffrischen, damit die Einlösung sichtbar ist
    if (['', 'gesendet'].includes(currentRoute())) render();
  } catch { /* nächstes Mal wieder */ } finally {
    notifying = false;
  }
}

/** Beim Server nachfragen, ob inzwischen neue Gutscheine angekommen sind */
async function checkForNew() {
  if (!state.user) return;
  checkNotifications();
  try {
    const me = await api('GET', '/api/me');
    if (!me.user) return;
    const hasNew = me.newCount > 0;
    state.newCount = me.newCount;
    // Schaut man gerade "Für mich" an, die neuen Gutscheine gleich anzeigen
    if (hasNew && currentRoute() === '' && !document.querySelector('dialog[open]')) render();
    else updateBadge();
  } catch { /* nächstes Mal wieder */ }
}

function render() {
  if (!state.user) return renderAuth();

  const route = currentRoute();
  const isActive = (r) => route === r || (r === 'gesendet' && route === 'bearbeiten');
  const tab = (r, id) => h('a', { href: `#/${r}`, id, class: `tab${isActive(r) ? ' active' : ''}` }, ROUTES[r].label);

  const main = h('main', {}, h('p', { class: 'loading' }, 'Lade …'));

  fill($app,
    h('header', { class: 'topbar' },
      h('a', { class: 'brand', href: '#/' }, h('span', { class: 'brand-icon' }, '🎟️'), 'Gutschein-Heftli'),
      h('div', { class: 'whoami' },
        h('span', { class: 'hello' }, 'Hallo, ', h('strong', {}, state.user.displayName), ' 👋'),
        h('a', { class: `btn btn-small${route === 'einstellungen' ? ' active' : ''}`, href: '#/einstellungen', title: 'Einstellungen' },
          '⚙️', h('span', { class: 'btn-label' }, ' Einstellungen')),
        h('button', { class: 'btn btn-small', onclick: logout }, 'Abmelden'))),
    h('nav', { class: 'tabs' },
      tab('', 'tab-received'),
      tab('gesendet'),
      h('a', { href: '#/neu', class: `btn btn-accent${route === 'neu' ? ' active' : ''}` }, '+ Neuer Gutschein')),
    main,
    h('footer', { class: 'footer' }, 'Mit ❤️ gemacht.'),
  );
  updateBadge();

  ROUTES[route].view(main).catch((err) => {
    if (!state.user) return; // Session abgelaufen → Login wird schon gezeigt
    fill(main, emptyState('🙈', 'Hoppla.', err.message));
  });
}

window.addEventListener('hashchange', () => {
  render();
  if (currentRoute() !== '') checkForNew();
});

// Neue Gutscheine auch ohne Neuladen bemerken: beim Zurückkehren in den Tab und jede Minute
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') checkForNew();
});
setInterval(() => {
  if (document.visibilityState === 'visible') checkForNew();
}, 60 * 1000);

// --------------------------------------------------------------------------
// Easter Eggs 🥚 (psst …)
// --------------------------------------------------------------------------

function emojiRain(emojis, count = 40) {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  for (let i = 0; i < count; i++) {
    const el = h('span', { class: 'rain', 'aria-hidden': 'true' }, emojis[i % emojis.length]);
    el.style.left = `${Math.random() * 100}vw`;
    el.style.fontSize = `${1.4 + Math.random() * 1.8}rem`;
    el.style.animationDuration = `${2.2 + Math.random() * 2.2}s`;
    el.style.animationDelay = `${Math.random() * 1.4}s`;
    el.style.setProperty('--r', `${Math.random() * 720 - 360}deg`);
    el.style.setProperty('--drift', `${Math.random() * 160 - 80}px`);
    el.addEventListener('animationend', () => el.remove());
    document.body.append(el);
  }
}

function replayAnimation(el, cls) {
  el.classList.remove(cls);
  void el.offsetWidth; // Animation neu starten
  el.classList.add(cls);
}

// 1) Ticket-Logo 7× schnell antippen → Gutschein-Regen
let logoTaps = 0;
let logoTimer = null;
document.addEventListener('click', (e) => {
  const icon = e.target.closest('.brand-icon');
  if (!icon) return;
  logoTaps++;
  clearTimeout(logoTimer);
  logoTimer = setTimeout(() => { logoTaps = 0; }, 1200);
  if (logoTaps > 1) e.preventDefault(); // nicht bei jedem Tippen die Seite neu aufbauen
  if (logoTaps < 7) {
    replayAnimation(icon, 'wiggle');
    return;
  }
  logoTaps = 0;
  replayAnimation(icon, 'spin');
  emojiRain(['🎟️', '🎁', '💖', '✨', '🎉', '🧡']);
  toast('🎉 Geheimer Gutschein-Regen! Du hast eindeutig zu viel Zeit.');
});

// 2) Irgendwo (nicht in einem Eingabefeld) "kornis" tippen → Kornis-Alarm
let typed = '';
document.addEventListener('keydown', (e) => {
  if (e.target.closest('input, textarea, select') || e.key.length !== 1) return;
  typed = (typed + e.key.toLowerCase()).slice(-6);
  if (typed !== 'kornis') return;
  typed = '';
  emojiRain(['🥣', '🌾', '🚨', '🍫'], 34);
  toast('🚨 Kornis-Alarm! Bitte NICHT mit Haferflocken mischen.');
});

// Service Worker registrieren, damit sich die Seite als App installieren lässt
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => { /* nicht schlimm, Seite läuft auch ohne */ });
}

(async function init() {
  try {
    const me = await api('GET', '/api/me');
    Object.assign(state, me);
  } catch {
    /* Server nicht erreichbar → Login-Ansicht */
  }
  render();
  checkNotifications();
})();
