/**
 * WARNING: Use at your own risk; LinkedIn UI/ToS can change.
 * Page: https://www.linkedin.com/in/{username}/detail/recent-activity/shares
 */

/* --------------------- Utilities --------------------- */

const sleep = (s) => new Promise(res => setTimeout(res, s * 1000));
const $all = (sel, root=document) => Array.from(root.querySelectorAll(sel));

// timeout helper that works with either a promise or a function returning a promise
const withTimeout = async (fnOrPromise, ms, msg='Timed out') => {
  let t;
  const timeoutP = new Promise((_, rej) => { t = setTimeout(() => rej(new Error(msg)), ms); });
  try {
    const p = (typeof fnOrPromise === 'function') ? fnOrPromise() : fnOrPromise;
    return await Promise.race([p, timeoutP]);
  } finally {
    clearTimeout(t);
  }
};

// visibility check (covers display/visibility/opacity/aria-hidden/layout)
function isVisible(el) {
  if (!el) return false;
  if (el.getAttribute && el.getAttribute('aria-hidden') === 'true') return false;
  const style = window.getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
  const hasLayout = el.offsetParent !== null || el.getClientRects().length > 0;
  return hasLayout;
}

/* --------------------- Element finders --------------------- */

// Broad selector for the “•••” menu trigger on each card
function getPostEditMenuButtons() {
  return $all(
    '.feed-shared-control-menu__trigger,' +
    'button[aria-label*="More options"],' +
    'button[aria-label*="More actions"],' +
    'button[aria-label*="Mehr"],' +   // DE
    'button[aria-label*="Más"],' +    // ES
    'button[aria-label*="Plus"],' +   // FR
    'button[aria-label*="更多"]'        // ZH
  ).filter(b => isVisible(b) && !isMarked(b));
}

// Menus often render at <body> level; get the newest visible one
async function waitForMenu(ms = 8000) {
  const looksLikeMenu = el => {
    if (!el) return false;
    const role = el.getAttribute?.('role');
    const cls = el.className || '';
    return role === 'menu' || role === 'dialog' ||
           /feed-shared-control-menu__content|artdeco-dropdown__content|artdeco-contextual|contextual/i.test(cls);
  };
  const start = performance.now();
  while (performance.now() - start < ms) {
    const cands = $all(
      '[role="menu"],[role="dialog"],' +
      '.feed-shared-control-menu__content,' +
      '.artdeco-dropdown__content,' +
      '.artdeco-contextual'
    ).filter(isVisible);
    const last = cands.at(-1);
    if (looksLikeMenu(last)) return last;
    await sleep(0.15);
  }
  throw new Error('Menu not found');
}

// Look for a delete-like option inside a menu (covers posts & reposts, multiple locales)
function findDeleteInMenu(menu) {
  const items = $all('button,[role="menuitem"],[role="button"]', menu);
  const txt = el => (el.textContent || el.getAttribute('aria-label') || el.getAttribute('title') || '').trim();

  // strong exact-ish matches first
  const strong = /(delete repost|delete post|remove repost|remove post)/i;
  let btn = items.find(i => strong.test(txt(i)));
  if (btn) return btn;

  // broader synonyms / languages
  const broad = /(delete|remove|trash|move to trash|supprimer|retirer|supprimer la publication|eliminar|quitar|borrar|löschen|entfernen|cancella|rimuovi|удалить|削除|삭제|删除)/i;
  btn = items.find(i => broad.test(txt(i)));
  if (btn) return btn;

  // style heuristic (danger/destructive)
  btn = items.find(i => /danger|destructive|negative|artdeco-button--danger/i.test(i.className || ''));
  return btn || null;
}

// Confirmation flow: click blue Delete and consider success when modal is removed OR hidden OR a toast appears
async function confirmDeletion() {
  // wait for modal to appear and be visible
  const modal = await withTimeout(async () => {
    const end = Date.now() + 15000;
    while (Date.now() < end) {
      const m = document.querySelector('[role="dialog"], .artdeco-modal');
      if (m && isVisible(m)) return m;
      await sleep(0.15);
    }
    throw new Error('Confirm modal not found');
  }, 16000, 'Confirm modal wait timed out');

  // find the confirm button
  const btns = $all('button,[role="button"]', modal);
  const txt = b => (b.textContent || b.getAttribute('aria-label') || b.getAttribute('title') || '').trim();
  const confirmRe = /(delete repost|delete|confirm|remove|oui|sí|si|ja|はい|確認|확인|確定)/i;

  let btn =
    btns.find(b => confirmRe.test(txt(b))) ||
    btns.find(b => (b.className || '').includes('artdeco-button--primary')) ||
    btns.at(-1);

  if (!btn) {
    console.warn('Modal buttons seen:', btns.map(txt));
    throw new Error('Confirm button not found');
  }

  // ensure it's interactable then click
  const readyBy = Date.now() + 5000;
  while (Date.now() < readyBy && (btn.disabled || !isVisible(btn))) {
    await sleep(0.15);
  }
  btn.focus();
  btn.click();
  if (isVisible(modal)) {
    btn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
  }

  // wait for modal to be removed OR hidden OR toast appears
  const end = Date.now() + 20000;
  while (Date.now() < end) {
    const gone = !document.contains(modal);
    const hidden = !isVisible(modal);
    const toast = document.querySelector('.artdeco-toast-item, .artdeco-toast');
    if (gone || hidden || toast) return;
    await sleep(0.2);
  }
  throw new Error('Modal did not close after confirming');
}

/* --------------------- Pagination: Show more results --------------------- */

// find the visible "Show more results" button (various labels/classes)
function findShowMoreButton() {
  // common LinkedIn class for the load-more button
  const classBtn = document.querySelector('.scaffold-finite-scroll__load-button');
  if (classBtn && isVisible(classBtn)) return classBtn;

  // generic buttons/links that look like "show more results"
  const candidates = $all('button, a[role="button"]').filter(isVisible);
  const match = candidates.find(el => {
    const t = (el.textContent || el.getAttribute('aria-label') || '').trim();
    return /^(show more( results)?|see more results|load more)$/i.test(t);
  });
  return match || null;
}

// Try to load more: click "Show more results" if present; else scroll bottom.
// Returns true if it looks like new content loaded.
async function loadMoreActivity() {
  const beforeHeight = document.body.scrollHeight;
  const beforeButtons = getPostEditMenuButtons().length;

  const moreBtn = findShowMoreButton();
  if (moreBtn) {
    moreBtn.scrollIntoView({ block: 'center' });
    moreBtn.click();
  } else {
    window.scrollTo(0, document.body.scrollHeight);
  }

  // wait for layout/network
  await sleep(2);

  const afterHeight = document.body.scrollHeight;
  const afterButtons = getPostEditMenuButtons().length;

  // New content likely if page grew, the button disappeared, or unprocessed buttons increased
  const stillHasButton = !!findShowMoreButton();
  return (afterHeight > beforeHeight) || (!stillHasButton && moreBtn) || (afterButtons > beforeButtons);
}

/* --------------------- Marking cards to avoid repeats --------------------- */

function markCard(triggerBtn, note='processed') {
  const card = triggerBtn.closest('[data-urn], article, .feed-shared-update-v2') || triggerBtn.closest('div');
  if (card) card.setAttribute('data-bulk-delete', note);
}
function isMarked(triggerBtn) {
  const card = triggerBtn.closest('[data-urn], article, .feed-shared-update-v2') || triggerBtn.closest('div');
  return card && card.getAttribute('data-bulk-delete');
}

/* --------------------- Core delete action --------------------- */

async function openMenuAndDelete(btn) {
  btn.scrollIntoView({ block: 'center' });
  await sleep(0.2);
  btn.click();

  const menu = await withTimeout(() => waitForMenu(), 8000, 'Menu not found');
  if (!(menu instanceof HTMLElement)) throw new Error('Menu not found');

  const del = findDeleteInMenu(menu);
  if (!del) {
    document.body.click();        // close menu
    markCard(btn, 'no-delete');   // e.g., ads or activities that can’t be deleted
    throw new Error('Delete option not found');
  }

  del.click();
  await withTimeout(() => confirmDeletion(), 15000, 'Confirm flow timed out');
  markCard(btn, 'deleted');
  await sleep(0.6);               // small throttle
}

/* --------------------- Main loop --------------------- */

async function init() {
  console.log('*** Starting activity deletion ***');
  let deleted = 0, skipped = 0, failures = 0;
  let noProgressStreak = 0;

  while (true) {
    const editMenuButtons = getPostEditMenuButtons();

    if (editMenuButtons.length === 0) {
      const loaded = await loadMoreActivity();
      if (!loaded) {
        noProgressStreak++;
        if (noProgressStreak >= 2) {
          console.log(`No more posts left to delete. Deleted=${deleted}, Skipped=${skipped}, Failures=${failures}`);
          break;
        }
        continue;
      }
      noProgressStreak = 0;
      continue;
    }

    // process visible batch
    for (const emButton of editMenuButtons) {
      try {
        await openMenuAndDelete(emButton);
        deleted++;
      } catch (err) {
        const msg = String(err && err.message || err);
        if (/Delete option not found/i.test(msg)) skipped++; else failures++;
        console.warn('Skipped one item:', msg);
        markCard(emButton, /Delete option not found/i.test(msg) ? 'no-delete' : 'failed');
        document.body.click();
        await sleep(0.3);
      }
    }

    // load next set (click Show more results if present)
    const loaded = await loadMoreActivity();
    if (!loaded) {
      // one more scan before quitting
      if (getPostEditMenuButtons().length === 0) {
        console.log(`No more posts left to delete. Deleted=${deleted}, Skipped=${skipped}, Failures=${failures}`);
        break;
      }
    }
  }

  console.log('>>> Done.');
  return true;
}

// Kick off
init();
