'use strict';

/*
 * Preferências deste aparelho: tema (automático/claro/escuro) e
 * notificações locais. Carregado no <head> para aplicar o tema antes da
 * primeira pintura e evitar clarão. Sem servidor push: os avisos são
 * verificados ao abrir/voltar ao aplicativo e enquanto ele está ativo.
 */
(function () {
  const script = typeof document !== 'undefined' ? document.currentScript : null;
  const PREFIX = (script && script.dataset && script.dataset.prefix) || 'app';
  const APP_NAME = (script && script.dataset && script.dataset.appName) || 'Aplicativo';
  const THEME_KEY = PREFIX + '.theme.v1';
  const NOTIF_KEY = PREFIX + '.notifications.v1';
  const SENT_KEY = PREFIX + '.notifications.sent.v1';
  const SENT_MAX_AGE_MS = 60 * 24 * 60 * 60 * 1000;
  const MAX_PER_CHECK = 4;

  let options = { getAlerts: null, onChange: null, toast: null };
  let intervalStarted = false;

  function storageGet(key) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch (_) { return null; }
  }
  function storageSet(key, value) {
    try {
      if (value == null) localStorage.removeItem(key);
      else localStorage.setItem(key, JSON.stringify(value));
    } catch (_) { /* continua em memória */ }
  }
  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#039;');
  }

  /* ---------- Tema ---------- */
  function normalizeThemePref(value) {
    return ['auto', 'light', 'dark'].includes(value) ? value : 'auto';
  }
  function effectiveTheme(pref, systemDark) {
    const normalized = normalizeThemePref(pref);
    if (normalized === 'dark') return 'dark';
    if (normalized === 'light') return 'light';
    return systemDark ? 'dark' : 'light';
  }
  function themePref() {
    return normalizeThemePref(storageGet(THEME_KEY));
  }
  function systemDark() {
    return typeof window !== 'undefined' && window.matchMedia &&
      window.matchMedia('(prefers-color-scheme: dark)').matches;
  }
  function applyTheme() {
    if (typeof document === 'undefined' || !document.documentElement) return;
    const pref = themePref();
    const effective = effectiveTheme(pref, systemDark());
    document.documentElement.dataset.theme = effective;
    document.documentElement.dataset.themePref = pref;
    document.documentElement.style.colorScheme = effective;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', effective === 'dark' ? '#0d1f33' : '#2563eb');
  }
  function setTheme(pref) {
    storageSet(THEME_KEY, normalizeThemePref(pref));
    applyTheme();
    if (options.onChange) options.onChange();
  }

  /* ---------- Notificações ---------- */
  function notificationsEnabled() {
    const saved = storageGet(NOTIF_KEY);
    return Boolean(saved && saved.enabled);
  }
  function setNotificationsEnabled(enabled) {
    storageSet(NOTIF_KEY, { enabled: Boolean(enabled) });
  }
  function permission() {
    if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
    return Notification.permission || 'default';
  }
  function pruneSent(sent, now) {
    const result = {};
    const reference = now || Date.now();
    Object.keys(sent || {}).forEach((key) => {
      const when = Number(sent[key]);
      if (when && reference - when < SENT_MAX_AGE_MS) result[key] = when;
    });
    return result;
  }
  function filterNewAlerts(alerts, sent) {
    const seen = sent || {};
    return (alerts || []).filter((alert) => alert && alert.key && !seen[alert.key]);
  }

  async function sendNotification(title, body, tag) {
    if (permission() !== 'granted') return false;
    const notificationOptions = {
      body: body || '',
      tag: tag || (PREFIX + '-aviso'),
      icon: './icon.svg',
      badge: './icon.svg',
      data: { url: './' }
    };
    try {
      if ('serviceWorker' in navigator) {
        const registration = await navigator.serviceWorker.ready;
        if (registration && registration.showNotification) {
          await registration.showNotification(title, notificationOptions);
          return true;
        }
      }
    } catch (_) { /* tenta o caminho direto abaixo */ }
    try {
      new Notification(title, notificationOptions);
      return true;
    } catch (_) { return false; }
  }

  async function checkAlerts(alerts) {
    if (!notificationsEnabled() || permission() !== 'granted') return 0;
    let sent = pruneSent(storageGet(SENT_KEY) || {});
    const fresh = filterNewAlerts(alerts, sent).slice(0, MAX_PER_CHECK);
    let delivered = 0;
    for (const alert of fresh) {
      const ok = await sendNotification(alert.title, alert.body, alert.key);
      if (ok) {
        sent[alert.key] = Date.now();
        delivered += 1;
      }
    }
    storageSet(SENT_KEY, sent);
    return delivered;
  }

  function checkNow() {
    if (!options.getAlerts) return Promise.resolve(0);
    let alerts = [];
    try { alerts = options.getAlerts() || []; } catch (_) { alerts = []; }
    return checkAlerts(alerts);
  }

  function toast(message) {
    if (options.toast) options.toast(message);
  }

  async function enableNotifications() {
    if (permission() === 'unsupported') {
      toast('Este navegador não oferece notificações para o aplicativo.');
      return false;
    }
    let result = permission();
    if (result === 'default') {
      try { result = await Notification.requestPermission(); } catch (_) { result = permission(); }
    }
    if (result !== 'granted') {
      setNotificationsEnabled(false);
      if (options.onChange) options.onChange();
      toast(result === 'denied'
        ? 'Notificações bloqueadas. Libere nas configurações do navegador/aplicativo e tente de novo.'
        : 'Permissão de notificação não concedida.');
      return false;
    }
    setNotificationsEnabled(true);
    if (options.onChange) options.onChange();
    toast('Notificações ativadas neste aparelho.');
    checkNow();
    return true;
  }

  function disableNotifications() {
    setNotificationsEnabled(false);
    if (options.onChange) options.onChange();
    toast('Notificações desativadas neste aparelho.');
  }

  async function testNotification() {
    if (permission() === 'unsupported') {
      toast('Este navegador não oferece notificações para o aplicativo.');
      return false;
    }
    if (permission() === 'denied') {
      toast('Notificações bloqueadas. Libere nas configurações do navegador/aplicativo e tente de novo.');
      return false;
    }
    if (permission() === 'default') {
      const enabled = await enableNotifications();
      if (!enabled) return false;
    }
    const ok = await sendNotification(
      APP_NAME,
      'Notificação de teste. Os avisos deste aparelho estão funcionando.',
      PREFIX + '-teste-' + Date.now()
    );
    toast(ok ? 'Notificação de teste enviada.' : 'Não foi possível enviar a notificação de teste.');
    return ok;
  }

  function statusInfo() {
    const perm = permission();
    if (perm === 'unsupported') {
      return { label: 'Sem suporte neste navegador', detail: 'Este navegador não oferece notificações para aplicativos web instalados.' };
    }
    if (perm === 'denied') {
      return {
        label: 'Bloqueadas',
        detail: 'O navegador bloqueou as notificações. Para liberar: abra as configurações do site/aplicativo no navegador (ou os ajustes de notificações do telefone para este aplicativo), permita notificações e volte aqui.'
      };
    }
    if (notificationsEnabled() && perm === 'granted') {
      return { label: 'Ativadas neste aparelho', detail: 'Os avisos são verificados ao abrir ou voltar ao aplicativo e enquanto ele está ativo.' };
    }
    return { label: 'Não ativadas', detail: 'Ative para receber avisos neste aparelho. O navegador vai pedir permissão.' };
  }

  function settingsHtml() {
    const pref = themePref();
    const status = statusInfo();
    const perm = permission();
    const themeButton = (value, label) =>
      '<button type="button" class="btn small ghost theme-option' + (pref === value ? ' selected' : '') +
      '" data-action="theme-set" data-theme="' + value + '" aria-pressed="' + (pref === value) + '">' + label + '</button>';
    let notifButtons = '';
    if (perm !== 'unsupported') {
      if (notificationsEnabled() && perm === 'granted') {
        notifButtons += '<button type="button" class="btn small secondary" data-action="notif-disable">Desativar neste aparelho</button>';
      } else {
        notifButtons += '<button type="button" class="btn small" data-action="notif-enable">Ativar neste aparelho</button>';
      }
      notifButtons += '<button type="button" class="btn small ghost" data-action="notif-test">Enviar notificação de teste</button>';
    }
    return '<section class="card"><h3>Aparência</h3>' +
      '<p class="muted">Tema deste aparelho. No automático, o aplicativo acompanha o tema do telefone.</p>' +
      '<div class="theme-options">' + themeButton('auto', 'Automático') + themeButton('light', 'Claro') + themeButton('dark', 'Escuro') + '</div></section>' +
      '<section class="card"><h3>Notificações</h3>' +
      '<p class="notice"><strong>' + escapeHtml(status.label) + '.</strong> ' + escapeHtml(status.detail) + '</p>' +
      '<p class="muted">Sem um servidor de avisos, não há garantia de notificação com o aplicativo totalmente fechado por muito tempo: ' +
      'os avisos são verificados ao abrir, ao voltar ao ' + escapeHtml(APP_NAME) + ' e enquanto ele está ativo ou recente. Não é um alarme garantido.</p>' +
      (notifButtons ? '<div class="form-actions">' + notifButtons + '</div>' : '') +
      '</section>';
  }

  function handleAction(action, target) {
    if (action === 'theme-set') { setTheme(target.dataset.theme); return true; }
    if (action === 'notif-enable') { enableNotifications(); return true; }
    if (action === 'notif-disable') { disableNotifications(); return true; }
    if (action === 'notif-test') { testNotification(); return true; }
    return false;
  }

  function init(initOptions) {
    options = Object.assign({}, options, initOptions || {});
    applyTheme();
    if (typeof window === 'undefined') return;
    if (window.matchMedia) {
      const media = window.matchMedia('(prefers-color-scheme: dark)');
      const onSystemChange = () => { if (themePref() === 'auto') applyTheme(); };
      if (media.addEventListener) media.addEventListener('change', onSystemChange);
      else if (media.addListener) media.addListener(onSystemChange);
    }
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') checkNow();
    });
    window.addEventListener('focus', () => checkNow());
    window.addEventListener('storage', (event) => {
      if (event.key === THEME_KEY) applyTheme();
    });
    if (!intervalStarted) {
      intervalStarted = true;
      window.setInterval(() => checkNow(), 15 * 60 * 1000);
    }
    checkNow();
  }

  applyTheme();

  const api = {
    init, settingsHtml, handleAction, checkNow, checkAlerts,
    themePref, setTheme, applyTheme,
    notificationsEnabled, enableNotifications, disableNotifications, testNotification,
    normalizeThemePref, effectiveTheme, pruneSent, filterNewAlerts
  };
  if (typeof window !== 'undefined') window.AppPrefs = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
