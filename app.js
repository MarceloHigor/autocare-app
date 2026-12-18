'use strict';

const CONFIG_KEY = 'autocare.config.v1';
const CACHE_KEY = 'autocare.cache.v1';
const PENDING_KEY = 'autocare.pending.v1';
const API_BASE = 'https://api.github.com';
const COLLECTIONS = ['vehicles', 'maintenances', 'scheduled', 'fuel'];

const TAG_GROUPS = [
  ['Revisão e motor', ['Troca de óleo', 'Filtro de óleo', 'Filtro de ar', 'Filtro de combustível', 'Velas de ignição', 'Correia dentada', 'Líquido de arrefecimento', 'Reservatório de água do radiador']],
  ['Freios e suspensão', ['Pastilhas de freio', 'Discos de freio', 'Fluido de freio', 'Amortecedores', 'Alinhamento', 'Balanceamento']],
  ['Pneus, bateria e outros', ['Pneus', 'Bateria', 'Palhetas do limpador', 'Ar-condicionado', 'Revisão completa', 'Inspeção geral']]
];

function emptyData() {
  return { version: 2, updatedAt: null, vehicles: [], maintenances: [], scheduled: [], fuel: [] };
}

function toNumber(value) {
  if (value === '' || value == null) return null;
  const n = Number(String(value).replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

function normalizeData(input) {
  const base = emptyData();
  if (!input || typeof input !== 'object' || Array.isArray(input)) return base;
  base.version = Number(input.version) || 1;
  base.updatedAt = input.updatedAt || null;
  COLLECTIONS.forEach((key) => {
    base[key] = Array.isArray(input[key])
      ? input[key].filter((item) => item && typeof item === 'object' && !Array.isArray(item)).map((item) => ({ ...item }))
      : [];
  });
  base.vehicles.forEach((v) => { v.kmAtual = toNumber(v.kmAtual); v.ano = toNumber(v.ano); });
  base.maintenances.forEach((m) => {
    m.km = toNumber(m.km); m.custoPecas = toNumber(m.custoPecas); m.custoMaoObra = toNumber(m.custoMaoObra);
  });
  base.scheduled.forEach((s) => { s.kmPrevista = toNumber(s.kmPrevista); if (!s.status) s.status = 'Pendente'; });
  base.fuel.forEach((f) => { f.km = toNumber(f.km); f.litros = toNumber(f.litros); f.precoLitro = toNumber(f.precoLitro); f.valorTotal = toNumber(f.valorTotal); });
  return base;
}

function clone(value) { return JSON.parse(JSON.stringify(value)); }

function encodeBase64Utf8(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function decodeBase64Utf8(base64) {
  const binary = atob(String(base64 || '').replace(/\s/g, ''));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

function isConflictStatus(status) { return status === 409 || status === 422; }

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#039;');
}

function makeId() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

function todayISO() {
  const now = new Date();
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 10);
}

function formatDate(value) {
  if (!value) return '';
  const parts = String(value).slice(0, 10).split('-');
  if (parts.length !== 3) return String(value);
  return parts[2] + '/' + parts[1] + '/' + parts[0];
}

function formatKm(value) {
  if (value == null || value === '') return '—';
  return Number(value).toLocaleString('pt-BR') + ' km';
}

function formatMoney(value) {
  return (Number(value) || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

const state = {
  view: 'home',
  data: emptyData(),
  sha: null,
  config: null,
  syncStatus: 'not-configured',
  syncMessage: 'Configurar',
  pending: null,
  conflict: null,
  saving: false,
  saveQueued: false,
  report: { start: '', end: '', veiculoId: 'all', preset: 'all' }
};

function storageGet(key) {
  try { const raw = localStorage.getItem(key); return raw ? JSON.parse(raw) : null; }
  catch (_) { return null; }
}

function storageSet(key, value) {
  try {
    if (value == null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch (_) { /* continua em memória */ }
}

function loadLocalState() {
  state.config = storageGet(CONFIG_KEY);
  const cache = storageGet(CACHE_KEY);
  if (cache && cache.data) { state.data = normalizeData(cache.data); state.sha = cache.sha || null; }
  state.pending = storageGet(PENDING_KEY);
  if (state.pending && state.pending.data) {
    state.data = normalizeData(state.pending.data);
    state.sha = state.pending.baseSha || state.sha;
  }
  if (!cloudEnabled()) {
    state.syncStatus = 'local'; state.syncMessage = 'Só neste telefone';
    state.pending = null;
  } else if (state.pending) {
    state.syncStatus = 'pending'; state.syncMessage = 'Nuvem pendente';
  } else {
    state.syncStatus = 'idle'; state.syncMessage = 'Nuvem ativa';
  }
}

function saveCache() {
  storageSet(CACHE_KEY, { data: state.data, sha: state.sha, savedAt: new Date().toISOString() });
}
function savePending() { storageSet(PENDING_KEY, state.pending || null); }

function setSync(status, message) {
  state.syncStatus = status; state.syncMessage = message;
  renderSyncButton(); renderBanner();
}

function apiUrl() {
  const cfg = state.config;
  const path = String(cfg.path || 'dados.json').split('/').map(encodeURIComponent).join('/');
  return API_BASE + '/repos/' + encodeURIComponent(cfg.owner) + '/' + encodeURIComponent(cfg.repo) + '/contents/' + path;
}

async function githubRequest(method, body, requestOptions) {
  const cfg = state.config;
  const opts = requestOptions || {};
  const url = opts.url || (apiUrl() + (method === 'GET' ? '?ref=' + encodeURIComponent(cfg.branch || 'main') : ''));
  const response = await fetch(url, {
    method,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: 'Bearer ' + cfg.token,
      'X-GitHub-Api-Version': '2022-11-28',
      ...(body ? { 'Content-Type': 'application/json' } : {})
    },
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store'
  });
  let payload = null;
  const text = await response.text();
  if (text) { try { payload = JSON.parse(text); } catch (_) { payload = null; } }
  if (!response.ok) {
    const error = new Error((payload && payload.message) || ('Erro ' + response.status));
    error.status = response.status;
    throw error;
  }
  return payload;
}

function friendlyError(error) {
  if (!navigator.onLine) return 'Sem conexão com a internet. As alterações ficaram guardadas neste aparelho.';
  if (error && error.status === 401) return 'O token foi recusado ou expirou. Gere um novo token limitado e atualize a configuração.';
  if (error && error.status === 403) return 'O GitHub recusou o acesso. Confira se o token é fino, está válido e tem Contents: Read and write somente no repositório de dados.';
  if (error && error.status === 404) return 'Repositório, branch ou arquivo não encontrado. Confira usuário, repositório privado, branch e caminho.';
  return 'Não foi possível sincronizar agora. As alterações ficaram guardadas neste aparelho.';
}

async function fetchRemote() {
  const payload = await githubRequest('GET');
  if (!payload || !payload.sha) throw new Error('Resposta inesperada do GitHub.');
  let content = payload.content;
  if (typeof content !== 'string' || !content) {
    const cfg = state.config;
    const blobUrl = API_BASE + '/repos/' + encodeURIComponent(cfg.owner) + '/' +
      encodeURIComponent(cfg.repo) + '/git/blobs/' + encodeURIComponent(payload.sha);
    const blob = await githubRequest('GET', null, { url: blobUrl });
    content = blob && blob.content;
  }
  if (typeof content !== 'string' || !content) throw new Error('O GitHub não retornou o conteúdo do arquivo de dados.');
  return { data: normalizeData(JSON.parse(decodeBase64Utf8(content))), sha: payload.sha || null };
}

async function createInitialRemote() {
  const initial = normalizeData(state.data);
  initial.updatedAt = new Date().toISOString();
  const payload = await githubRequest('PUT', {
    message: 'AutoCare: criar arquivo inicial de dados',
    content: encodeBase64Utf8(JSON.stringify(initial, null, 2) + '\n'),
    branch: state.config.branch || 'main'
  });
  return { data: initial, sha: payload && payload.content ? payload.content.sha : null };
}

async function loadRemote(options) {
  const opts = options || {};
  if (!cloudEnabled()) { setSync('local', 'Só neste telefone'); return false; }
  if (state.pending && !opts.force) { setSync('pending', 'Nuvem pendente'); return false; }
  setSync('syncing', 'Sincronizando…');
  try {
    let remote;
    try { remote = await fetchRemote(); }
    catch (error) {
      if (error.status !== 404) throw error;
      remote = await createInitialRemote();
    }
    state.data = remote.data; state.sha = remote.sha;
    state.pending = null; state.conflict = null;
    saveCache(); savePending();
    setSync('ok', 'Nuvem sincronizada');
    render();
    checkNotifications();
    return true;
  } catch (error) {
    setSync('error', 'Erro ao sincronizar');
    if (!opts.silent) showToast(friendlyError(error));
    renderBanner(error);
    return false;
  }
}

async function saveRemote(explicitOverwrite) {
  if (!cloudEnabled()) {
    state.pending = null; savePending(); saveCache();
    setSync('local', 'Só neste telefone');
    return false;
  }
  if (state.saving) { state.saveQueued = true; return false; }
  state.saving = true;
  state.data.updatedAt = new Date().toISOString();
  state.pending = { data: clone(state.data), baseSha: state.sha, savedAt: new Date().toISOString() };
  savePending(); saveCache();
  setSync('syncing', 'Salvando…');
  try {
    const body = {
      message: 'AutoCare: atualizar registros (' + (state.config.recorderName || 'aparelho') + ')',
      content: encodeBase64Utf8(JSON.stringify(state.data, null, 2) + '\n'),
      branch: state.config.branch || 'main'
    };
    if (state.sha) body.sha = state.sha;
    const payload = await githubRequest('PUT', body);
    state.sha = payload && payload.content ? payload.content.sha : state.sha;
    state.pending = null; state.conflict = null;
    savePending(); saveCache();
    setSync('ok', 'Nuvem sincronizada');
    if (explicitOverwrite) showToast('Suas alterações foram salvas.');
    checkNotifications();
    return true;
  } catch (error) {
    if (isConflictStatus(error.status)) {
      try {
        const remote = await fetchRemote();
        state.conflict = {
          localData: clone(state.data), serverData: remote.data,
          serverSha: remote.sha, detectedAt: new Date().toISOString()
        };
        setSync('conflict', 'Conflito');
        renderBanner();
        showToast('Outra alteração foi salva antes. Nada foi sobrescrito.');
      } catch (_) {
        setSync('pending', 'Nuvem pendente'); renderBanner(error);
      }
    } else {
      setSync('pending', 'Nuvem pendente'); renderBanner(error); showToast(friendlyError(error));
    }
    return false;
  } finally {
    state.saving = false;
    if (state.saveQueued && !state.conflict) { state.saveQueued = false; saveRemote(false); }
  }
}

function checkNotifications() {
  if (typeof window !== 'undefined' && window.AppPrefs) window.AppPrefs.checkNow();
}

function markChanged() {
  state.data.updatedAt = new Date().toISOString();
  saveCache(); render();
  checkNotifications();
  if (cloudEnabled()) {
    state.pending = { data: clone(state.data), baseSha: state.sha, savedAt: new Date().toISOString() };
    savePending(); saveRemote(false);
  }
}

async function resolveConflictUseServer() {
  if (!state.conflict) return;
  state.data = normalizeData(state.conflict.serverData);
  state.sha = state.conflict.serverSha;
  state.pending = null; state.conflict = null;
  savePending(); saveCache();
  setSync('ok', 'Nuvem sincronizada'); render();
  showToast('Versão mais recente do GitHub carregada.');
}

async function resolveConflictKeepLocal() {
  if (!state.conflict) return;
  state.data = normalizeData(state.conflict.localData);
  state.sha = state.conflict.serverSha;
  state.conflict = null;
  renderBanner();
  await saveRemote(true);
  render();
}

function el(id) { return document.getElementById(id); }

let toastTimer = null;
function showToast(message) {
  const toast = el('toast');
  if (!toast) return;
  toast.textContent = message;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, 4200);
}

function renderSyncButton() {
  const button = el('syncButton');
  if (!button) return;
  button.textContent = state.syncMessage;
  button.className = 'sync-button' +
    (state.syncStatus === 'ok' ? ' ok' :
     state.syncStatus === 'pending' || state.syncStatus === 'conflict' ? ' warn' :
     state.syncStatus === 'error' ? ' error' : '');
}

function renderBanner(error) {
  const banner = el('statusBanner');
  if (!banner) return;
  if (state.conflict) {
    banner.className = 'status-banner';
    banner.innerHTML = '<strong>Conflito de sincronização.</strong> Outra versão foi salva no GitHub antes da sua. ' +
      'Nada foi sobrescrito. Escolha qual versão fica:' +
      '<div class="banner-actions">' +
      '<button type="button" class="btn small" data-action="conflict-server">Usar versão do GitHub</button>' +
      '<button type="button" class="btn small secondary" data-action="conflict-local">Manter minhas alterações</button></div>';
    banner.hidden = false;
    return;
  }
  if (state.syncStatus === 'pending' || state.syncStatus === 'error') {
    banner.className = 'status-banner' + (state.syncStatus === 'error' ? ' error' : '');
    banner.innerHTML = '<strong>Alterações pendentes neste aparelho.</strong> ' +
      escapeHtml(error ? friendlyError(error) : 'Elas serão enviadas quando a sincronização funcionar.') +
      '<div class="banner-actions"><button type="button" class="btn small" data-action="retry-sync">Tentar novamente</button></div>';
    banner.hidden = false;
    return;
  }
  banner.hidden = true;
  banner.innerHTML = '';
}

function vehicleById(id) { return state.data.vehicles.find((v) => v.id === id) || null; }
function vehicleName(v) {
  if (!v) return 'Veículo removido';
  return [v.marca, v.modelo, v.versao, v.ano].filter(Boolean).join(' ');
}
function maintenanceTotal(m) { return (Number(m.custoPecas) || 0) + (Number(m.custoMaoObra) || 0); }

function sortedMaintenances(list) {
  return [...list].sort((a, b) => String(b.data || '').localeCompare(String(a.data || '')) ||
    String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
}

function scheduledAlert(s) {
  if (s.status && s.status !== 'Pendente') return null;
  const vehicle = vehicleById(s.veiculoId);
  let level = null;
  const reasons = [];
  if (s.dataPrevista) {
    const today = new Date(todayISO() + 'T00:00:00');
    const due = new Date(String(s.dataPrevista).slice(0, 10) + 'T00:00:00');
    const days = Math.round((due - today) / 86400000);
    if (days < 0) { level = 'overdue'; reasons.push('vencida há ' + Math.abs(days) + (Math.abs(days) === 1 ? ' dia' : ' dias')); }
    else if (days <= 7) { level = level || 'soon'; reasons.push(days === 0 ? 'vence hoje' : 'faltam ' + days + (days === 1 ? ' dia' : ' dias')); }
  }
  if (s.kmPrevista != null && vehicle && vehicle.kmAtual != null) {
    const remaining = s.kmPrevista - vehicle.kmAtual;
    if (remaining < 0) { level = 'overdue'; reasons.push('passou ' + formatKm(Math.abs(remaining))); }
    else if (remaining <= 500) { level = level || 'soon'; reasons.push('faltam ' + formatKm(remaining)); }
  }
  return level ? { level, reasons } : null;
}

function pendingScheduled() {
  return state.data.scheduled
    .filter((s) => !s.status || s.status === 'Pendente')
    .sort((a, b) => String(a.dataPrevista || '9999').localeCompare(String(b.dataPrevista || '9999')) ||
      (a.kmPrevista == null ? 1e12 : a.kmPrevista) - (b.kmPrevista == null ? 1e12 : b.kmPrevista));
}

/*
 * Avisos de manutenção: perto (até 7 dias ou 500 km) avisa uma vez por
 * agendamento/alvo; vencida repete no máximo uma vez por dia.
 */
function autocareAlerts() {
  const today = todayISO();
  const alerts = [];
  pendingScheduled().forEach((scheduled) => {
    const alert = scheduledAlert(scheduled);
    if (!alert) return;
    const vehicle = vehicleById(scheduled.veiculoId);
    const description = scheduled.descricao || 'Manutenção';
    const where = vehicle ? ' (' + vehicleName(vehicle) + ')' : '';
    if (alert.level === 'overdue') {
      alerts.push({
        key: 'manutencao-vencida-' + scheduled.id + '-' + today,
        title: 'AutoCare: manutenção vencida',
        body: description + where + ' — ' + alert.reasons.join(' · ') + '. Abra o AutoCare para ver os detalhes.'
      });
    } else {
      alerts.push({
        key: 'manutencao-perto-' + scheduled.id + '-' +
          (scheduled.dataPrevista || '') + '-' + (scheduled.kmPrevista == null ? '' : scheduled.kmPrevista),
        title: 'AutoCare: manutenção perto',
        body: description + where + ' — ' + alert.reasons.join(' · ') + '. Abra o AutoCare para ver os detalhes.'
      });
    }
  });
  return alerts;
}

function scheduledCard(s) {
  const alert = scheduledAlert(s);
  const vehicle = vehicleById(s.veiculoId);
  const when = [s.dataPrevista ? formatDate(s.dataPrevista) : '', s.kmPrevista != null ? formatKm(s.kmPrevista) : '']
    .filter(Boolean).join(' · ') || 'Sem data/km previstos';
  const badge = alert
    ? '<span class="badge ' + (alert.level === 'overdue' ? 'danger' : 'warning') + '">' +
      (alert.level === 'overdue' ? 'Vencida' : 'Perto') + ': ' + escapeHtml(alert.reasons.join(' · ')) + '</span>'
    : '<span class="badge">Agendada</span>';
  return '<article class="record-card' + (alert ? ' alert-card' + (alert.level === 'overdue' ? ' overdue' : '') : '') + '">' +
    '<div class="record-head"><h3>' + escapeHtml(s.descricao || 'Manutenção') + '</h3>' + badge + '</div>' +
    '<div class="record-meta">' + escapeHtml(vehicleName(vehicle)) + '<br>Prevista: ' + escapeHtml(when) + '</div>' +
    (s.observacoes ? '<p class="record-notes">' + escapeHtml(s.observacoes) + '</p>' : '') +
    '<div class="record-actions">' +
    '<button type="button" class="btn small" data-action="complete-scheduled" data-id="' + escapeHtml(s.id) + '">Registrar como feita</button>' +
    '<button type="button" class="btn small secondary" data-action="edit-scheduled" data-id="' + escapeHtml(s.id) + '">Editar</button>' +
    '<button type="button" class="btn small danger" data-action="delete-scheduled" data-id="' + escapeHtml(s.id) + '">Excluir</button>' +
    '</div></article>';
}

function maintenanceCard(m) {
  const vehicle = vehicleById(m.veiculoId);
  const parts = Number(m.custoPecas) || 0;
  const labor = Number(m.custoMaoObra) || 0;
  const total = parts + labor;
  const split = total > 0
    ? '<div class="cost-split"><div class="cost-bar"><span class="parts" style="width:' +
      Math.round(parts / total * 100) + '%"></span><span class="labor" style="width:' +
      Math.round(labor / total * 100) + '%"></span></div>' +
      '<div class="cost-legend"><span>Peças ' + formatMoney(parts) + '</span><span>Mão de obra ' + formatMoney(labor) + '</span></div></div>'
    : '';
  return '<article class="record-card">' +
    '<div class="record-head"><h3>' + escapeHtml(m.descricao || 'Manutenção') + '</h3>' +
    '<span class="badge">' + formatMoney(total) + '</span></div>' +
    '<div class="record-meta">' + escapeHtml(vehicleName(vehicle)) +
    (m.data ? '<br>' + formatDate(m.data) : '') +
    (m.km != null ? ' · ' + formatKm(m.km) : '') +
    (m.oficina ? '<br>Oficina: ' + escapeHtml(m.oficina) : '') + '</div>' +
    split +
    (m.observacoes ? '<p class="record-notes">' + escapeHtml(m.observacoes) + '</p>' : '') +
    '<div class="record-actions">' +
    '<button type="button" class="btn small secondary" data-action="edit-maintenance" data-id="' + escapeHtml(m.id) + '">Editar</button>' +
    '<button type="button" class="btn small danger" data-action="delete-maintenance" data-id="' + escapeHtml(m.id) + '">Excluir</button>' +
    '</div></article>';
}

function emptyState(title, text, actionHtml) {
  return '<div class="empty"><strong>' + escapeHtml(title) + '</strong>' + escapeHtml(text) +
    (actionHtml ? '<div style="margin-top:14px">' + actionHtml + '</div>' : '') + '</div>';
}

function renderHome() {
  const vehicles = state.data.vehicles;
  const scheduled = pendingScheduled();
  const alerts = scheduled.filter((s) => scheduledAlert(s));
  const recent = sortedMaintenances(state.data.maintenances).slice(0, 3);
  const totalSpent = state.data.maintenances.reduce((sum, m) => sum + maintenanceTotal(m), 0);
  const year = todayISO().slice(0, 4);
  const yearSpent = state.data.maintenances
    .filter((m) => String(m.data || '').startsWith(year))
    .reduce((sum, m) => sum + maintenanceTotal(m), 0);

  let html = '';
  if (!vehicles.length) {
    html += '<section class="hero"><h2>Bem-vindo ao AutoCare</h2>' +
      '<p>Cadastre seu veículo para registrar manutenções, acompanhar as próximas revisões e controlar os gastos.</p>' +
      '<div class="hero-actions"><button type="button" class="btn light" data-action="new-vehicle">Cadastrar veículo</button></div></section>';
  } else {
    const v = vehicles[0];
    html += '<section class="hero"><h2>' + escapeHtml(vehicleName(v)) + '</h2>' +
      '<p>' + (v.motorizacao ? escapeHtml(v.motorizacao) + ' · ' : '') + 'Quilometragem atual: <strong>' + formatKm(v.kmAtual) + '</strong></p>' +
      '<div class="stat-inline">' +
      '<div><strong>' + formatMoney(totalSpent) + '</strong><span>Gastos com manutenção</span></div>' +
      '<div><strong>' + formatMoney(yearSpent) + '</strong><span>Em ' + year + '</span></div>' +
      '<div><strong>' + scheduled.length + '</strong><span>Próximas agendadas</span></div></div>' +
      '<div class="hero-actions">' +
      '<button type="button" class="btn light" data-action="new-maintenance">Registrar manutenção</button>' +
       '<button type="button" class="btn light" data-action="new-scheduled">Agendar próxima</button>' +
      '<button type="button" class="btn light" data-action="new-fuel">Registrar abastecimento</button>' +
      '<button type="button" class="btn light" data-action="update-km" data-id="' + escapeHtml(v.id) + '">Atualizar km</button>' +
      '</div></section>';
    if (vehicles.length > 1) {
      html += '<div class="section-title"><div><h2>Meus veículos</h2></div>' +
        '<button type="button" class="btn small secondary" data-action="new-vehicle">Novo veículo</button></div>' +
        '<div class="record-list">' + vehicles.map((item) =>
          '<article class="record-card"><div class="record-head"><h3>' + escapeHtml(vehicleName(item)) + '</h3>' +
          '<span class="badge">' + formatKm(item.kmAtual) + '</span></div>' +
          '<div class="record-actions"><button type="button" class="btn small secondary" data-action="edit-vehicle" data-id="' + escapeHtml(item.id) + '">Editar</button>' +
          '<button type="button" class="btn small secondary" data-action="update-km" data-id="' + escapeHtml(item.id) + '">Atualizar km</button></div></article>'
        ).join('') + '</div>';
    }
  }

  if (alerts.length) {
    html += '<div class="section-title"><div><h2>Atenção</h2><p>Manutenção vencida ou faltando 7 dias / 500 km.</p></div></div>' +
      '<div class="record-list">' + alerts.map(scheduledCard).join('') + '</div>';
  }

  html += '<div class="section-title"><div><h2>Próximas manutenções</h2></div>' +
    (vehicles.length ? '<button type="button" class="btn small secondary" data-action="new-scheduled">Agendar</button>' : '') + '</div>';
  html += scheduled.length
    ? '<div class="record-list">' + scheduled.slice(0, 3).map(scheduledCard).join('') + '</div>'
    : emptyState('Nada agendado', 'Agende a próxima troca de óleo ou revisão por data e/ou quilometragem.');

  const fuelList = sortedFuel(state.data.fuel);
  const fuelMonth = todayISO().slice(0, 7);
  const fuelMonthTotal = fuelList.filter((f) => String(f.data || '').startsWith(fuelMonth)).reduce((sum, f) => sum + fuelTotal(f), 0);
  html += '<div class="section-title"><div><h2>Combustível</h2><p>Gasto no mês: ' + formatMoney(fuelMonthTotal) + '</p></div>' +
    (vehicles.length ? '<button type="button" class="btn small secondary" data-action="open-fuel">Ver abastecimentos</button>' : '') + '</div>';
  html += fuelList.length
    ? '<div class="record-list">' + fuelList.slice(0, 3).map(fuelCard).join('') + '</div>'
    : emptyState('Nenhum abastecimento registrado', 'Registre gasolina, etanol ou diesel com litros, preço e quilometragem.');

  html += '<div class="section-title"><div><h2>Últimas manutenções</h2></div>' +
    (vehicles.length ? '<button type="button" class="btn small secondary" data-action="new-maintenance">Registrar</button>' : '') + '</div>';
  html += recent.length
    ? '<div class="record-list">' + recent.map(maintenanceCard).join('') + '</div>'
    : emptyState('Nenhuma manutenção registrada', 'Quando fizer um serviço no carro, registre aqui com custo de peças e mão de obra.');
  return html;
}


function fuelTotal(f) {
  if (f.valorTotal != null) return Number(f.valorTotal) || 0;
  return (Number(f.litros) || 0) * (Number(f.precoLitro) || 0);
}
function sortedFuel(list) {
  return [...list].sort((a, b) => String(b.data || '').localeCompare(String(a.data || '')));
}
function fuelCard(f) {
  const vehicle = vehicleById(f.veiculoId);
  return '<article class="record-card"><div class="record-head"><h3>' + escapeHtml(f.tipo || 'Combustível') + '</h3>' +
    '<span class="badge">' + formatMoney(fuelTotal(f)) + '</span></div>' +
    '<div class="record-meta">' + escapeHtml(vehicleName(vehicle)) +
    (f.data ? '<br>' + formatDate(f.data) : '') +
    (f.km != null ? ' · ' + formatKm(f.km) : '') +
    (f.litros != null ? '<br>' + String(f.litros).replace('.', ',') + ' litros' : '') +
    (f.precoLitro != null ? ' · ' + formatMoney(f.precoLitro) + '/litro' : '') +
    (f.posto ? '<br>Posto: ' + escapeHtml(f.posto) : '') + '</div>' +
    (f.observacoes ? '<p class="record-notes">' + escapeHtml(f.observacoes) + '</p>' : '') +
    '<div class="record-actions">' +
    '<button type="button" class="btn small secondary" data-action="edit-fuel" data-id="' + escapeHtml(f.id) + '">Editar</button>' +
    '<button type="button" class="btn small danger" data-action="delete-fuel" data-id="' + escapeHtml(f.id) + '">Excluir</button>' +
    '</div></article>';
}
function renderFuel() {
  const list = sortedFuel(state.data.fuel);
  const total = list.reduce((sum, f) => sum + fuelTotal(f), 0);
  const month = todayISO().slice(0, 7);
  const monthTotal = list.filter((f) => String(f.data || '').startsWith(month)).reduce((sum, f) => sum + fuelTotal(f), 0);
  const liters = list.reduce((sum, f) => sum + (Number(f.litros) || 0), 0);
  return '<div class="page-title"><h2>Combustível</h2><p>Abastecimentos e gastos com gasolina, etanol ou diesel.</p></div>' +
    (state.data.vehicles.length ? '<p><button type="button" class="btn" data-action="new-fuel">Registrar abastecimento</button></p>' : '') +
    '<div class="report-summary">' +
    '<div class="stat-card"><strong>' + formatMoney(monthTotal) + '</strong><span>Gasto no mês</span></div>' +
    '<div class="stat-card"><strong>' + formatMoney(total) + '</strong><span>Total registrado</span></div>' +
    '<div class="stat-card"><strong>' + String(Math.round(liters * 100) / 100).replace('.', ',') + ' L</strong><span>Litros registrados</span></div>' +
    '<div class="stat-card"><strong>' + list.length + '</strong><span>Abastecimentos</span></div></div>' +
    (list.length ? '<div class="record-list">' + list.map(fuelCard).join('') + '</div>'
      : emptyState('Nenhum abastecimento', 'Registre o primeiro abastecimento com valor, litros e quilometragem.'));
}

function renderHistory() {
  const list = sortedMaintenances(state.data.maintenances);
  return '<div class="page-title"><h2>Histórico</h2><p>Todas as manutenções realizadas, da mais recente para a mais antiga.</p></div>' +
    (state.data.vehicles.length
      ? '<p><button type="button" class="btn" data-action="new-maintenance">Registrar manutenção</button></p>' : '') +
    (list.length ? '<div class="record-list">' + list.map(maintenanceCard).join('') + '</div>'
      : emptyState('Histórico vazio', 'Nenhuma manutenção realizada foi registrada ainda.'));
}

function renderScheduled() {
  const list = pendingScheduled();
  return '<div class="page-title"><h2>Próximas manutenções</h2><p>Agende por data, por quilometragem ou pelos dois. O aviso aparece quando faltarem 7 dias ou 500 km, e também se vencer.</p></div>' +
    (state.data.vehicles.length
      ? '<p><button type="button" class="btn" data-action="new-scheduled">Agendar manutenção</button></p>' : '') +
    (list.length ? '<div class="record-list">' + list.map(scheduledCard).join('') + '</div>'
      : emptyState('Nada agendado', 'Nenhuma próxima manutenção está agendada.'));
}

function reportList() {
  const r = state.report;
  return sortedMaintenances(state.data.maintenances.filter((m) => {
    if (r.veiculoId !== 'all' && m.veiculoId !== r.veiculoId) return false;
    if (r.start && String(m.data || '') < r.start) return false;
    if (r.end && String(m.data || '') > r.end) return false;
    return true;
  }));
}

function renderReports() {
  const r = state.report;
  const list = reportList();
  const total = list.reduce((sum, m) => sum + maintenanceTotal(m), 0);
  const parts = list.reduce((sum, m) => sum + (Number(m.custoPecas) || 0), 0);
  const labor = list.reduce((sum, m) => sum + (Number(m.custoMaoObra) || 0), 0);
  const average = list.length ? total / list.length : 0;
  const biggest = list.reduce((max, m) => Math.max(max, maintenanceTotal(m)), 0);
  const months = {};
  list.forEach((m) => {
    const key = String(m.data || '').slice(0, 7);
    if (key.length === 7) months[key] = (months[key] || 0) + maintenanceTotal(m);
  });
  const monthKeys = Object.keys(months).sort();
  const maxMonth = monthKeys.reduce((max, k) => Math.max(max, months[k]), 0);
  const monthLabel = (key) => {
    const names = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
    return names[Number(key.slice(5, 7)) - 1] + '/' + key.slice(0, 4);
  };
  const presetBtn = (key, label) =>
    '<button type="button" class="tag' + (r.preset === key ? ' selected' : '') +
    '" data-action="report-preset" data-preset="' + key + '">' + label + '</button>';

  let html = '<div class="page-title"><h2>Relatórios</h2><p>Gastos e manutenções no período escolhido.</p></div>' +
    '<section class="card"><div class="preset-row">' +
    presetBtn('30d', 'Últimos 30 dias') + presetBtn('6m', 'Últimos 6 meses') +
    presetBtn('year', 'Este ano') + presetBtn('all', 'Tudo') + '</div>' +
    '<form id="reportForm" class="report-filters">' +
    '<div class="field"><label for="reportStart">Data inicial</label><input id="reportStart" name="start" type="date" value="' + escapeHtml(r.start) + '"></div>' +
    '<div class="field"><label for="reportEnd">Data final</label><input id="reportEnd" name="end" type="date" value="' + escapeHtml(r.end) + '"></div>' +
    (state.data.vehicles.length > 1
      ? '<div class="field"><label for="reportVehicle">Veículo</label><select id="reportVehicle" name="veiculoId">' +
        '<option value="all"' + (r.veiculoId === 'all' ? ' selected' : '') + '>Todos</option>' +
        state.data.vehicles.map((v) => '<option value="' + escapeHtml(v.id) + '"' +
          (r.veiculoId === v.id ? ' selected' : '') + '>' + escapeHtml(vehicleName(v)) + '</option>').join('') +
        '</select></div>' : '') +
    '<div class="field"><label>&nbsp;</label><button type="submit" class="btn secondary">Aplicar filtro</button></div>' +
    '</form></section>';

  html += '<div class="report-summary">' +
    '<div class="stat-card"><strong>' + formatMoney(total) + '</strong><span>Total no período</span></div>' +
    '<div class="stat-card"><strong>' + list.length + '</strong><span>Manutenções</span></div>' +
    '<div class="stat-card"><strong>' + formatMoney(parts) + '</strong><span>Peças</span></div>' +
    '<div class="stat-card"><strong>' + formatMoney(labor) + '</strong><span>Mão de obra</span></div>' +
    '<div class="stat-card"><strong>' + formatMoney(average) + '</strong><span>Custo médio</span></div>' +
    '<div class="stat-card"><strong>' + formatMoney(biggest) + '</strong><span>Maior gasto</span></div></div>';

  if (monthKeys.length) {
    html += '<section class="card"><h3>Evolução mensal</h3>' + monthKeys.map((k) =>
      '<div class="month-row"><span>' + monthLabel(k) + '</span>' +
      '<div class="month-bar"><span style="width:' + (maxMonth ? Math.round(months[k] / maxMonth * 100) : 0) + '%"></span></div>' +
      '<span class="month-value">' + formatMoney(months[k]) + '</span></div>').join('') + '</section>';
  }

  html += '<div class="section-title"><div><h2>Manutenções do período</h2></div></div>' +
    (list.length ? '<div class="record-list">' + list.map(maintenanceCard).join('') + '</div>'
      : emptyState('Nada no período', 'Nenhuma manutenção encontrada com esse filtro.'));
  return html;
}

function renderMore() {
  const vehicles = state.data.vehicles;
  let html = '<div class="page-title"><h2>Mais</h2><p>Veículos, aparência, notificações, sincronização e backup.</p></div>';
  html += '<div class="section-title"><div><h2>Veículos</h2></div>' +
    '<button type="button" class="btn small secondary" data-action="new-vehicle">Novo veículo</button></div>';
  html += vehicles.length
    ? '<div class="record-list">' + vehicles.map((v) =>
        '<article class="record-card"><div class="record-head"><h3>' + escapeHtml(vehicleName(v)) + '</h3>' +
        '<span class="badge">' + formatKm(v.kmAtual) + '</span></div>' +
        '<div class="record-meta">' + (v.motorizacao ? 'Motorização: ' + escapeHtml(v.motorizacao) : 'Motorização não informada') + '</div>' +
        '<div class="record-actions">' +
        '<button type="button" class="btn small secondary" data-action="edit-vehicle" data-id="' + escapeHtml(v.id) + '">Editar</button>' +
        '<button type="button" class="btn small secondary" data-action="update-km" data-id="' + escapeHtml(v.id) + '">Atualizar km</button>' +
        '<button type="button" class="btn small danger" data-action="delete-vehicle" data-id="' + escapeHtml(v.id) + '">Excluir</button>' +
        '</div></article>').join('') + '</div>'
    : emptyState('Nenhum veículo', 'Cadastre seu veículo para começar.');

  if (typeof window !== 'undefined' && window.AppPrefs) html += window.AppPrefs.settingsHtml();

  const cfg = state.config || {};
  html += '<div class="section-title"><div><h2>Sincronização e backup</h2>' +
    '<p>Por padrão, os dados ficam só neste telefone e o aplicativo funciona sem conta e sem internet. A nuvem no GitHub é opcional.</p></div></div>' +
    '<section class="card"><h3>Nuvem (opcional)</h3>' +
    '<p class="notice">' + (cloudEnabled()
      ? 'Nuvem ativada: os dados também são salvos no repositório privado do GitHub.'
      : 'Dados salvos só neste telefone. Nada sai do aparelho.') + '</p>' +
    '<form id="settingsForm" class="form-grid settings-form">' +
    '<div class="field"><label><input type="checkbox" name="cloudEnabled" value="1"' +
    (cfg.cloudEnabled ? ' checked' : '') + '> Salvar também na nuvem (GitHub)</label>' +
    '<div class="hint">Desligado por padrão. Ao ativar, preencha os campos abaixo. Ao desativar, volta a salvar só neste telefone, sem apagar dados.</div></div>' +
    fieldHtml('owner', 'Usuário do GitHub (owner)', 'text', true, null, cfg.owner || '', 'Dono do repositório privado de dados.') +
    fieldHtml('repo', 'Repositório privado de dados', 'text', true, null, cfg.repo || 'autocare-dados', '') +
    fieldHtml('branch', 'Branch', 'text', false, null, cfg.branch || 'main', '') +
    fieldHtml('path', 'Arquivo de dados', 'text', false, null, cfg.path || 'dados.json', '') +
    fieldHtml('recorderName', 'Nome de quem registra neste aparelho', 'text', false, null, cfg.recorderName || '', '') +
    '<div class="field"><label for="field-token">Token fino do GitHub</label>' +
    '<input id="field-token" name="token" type="password" autocomplete="off" placeholder="' +
    (cfg.token ? 'Token já configurado — deixe vazio para manter' : 'Cole o token fino aqui') + '">' +
    '<div class="hint">Token fino com acesso somente ao repositório de dados e permissão Contents: Read and write. Nunca envie o token por mensagem.</div></div>' +
    '<div class="form-actions"><button type="submit" class="btn">Salvar configuração</button>' +
    (cfg.token ? '<button type="button" class="btn danger" data-action="remove-token">Remover token deste aparelho</button>' : '') +
    '</div></form></section>';

  html += '<section class="card"><h3>Backup em arquivo</h3>' +
    '<p class="muted">Exporte um JSON sem token para guardar fora do GitHub, ou importe um backup para substituir os dados atuais.</p>' +
    '<div class="form-actions">' +
    '<button type="button" class="btn secondary" data-action="export">Exportar registros</button>' +
    '<button type="button" class="btn ghost" data-action="import">Importar backup</button>' +
    '<input id="importFile" type="file" accept="application/json,.json" hidden>' +
    '</div></section>';
  return html;
}

function fieldHtml(name, label, type, required, options, value, hint) {
  const id = 'field-' + name;
  let control;
  if (type === 'textarea') {
    control = '<textarea id="' + id + '" name="' + name + '"' + (required ? ' required' : '') + '>' + escapeHtml(value || '') + '</textarea>';
  } else if (type === 'select') {
    control = '<select id="' + id + '" name="' + name + '">' + (options || []).map((opt) => {
      const val = typeof opt === 'object' ? opt.value : opt;
      const lab = typeof opt === 'object' ? opt.label : opt;
      return '<option value="' + escapeHtml(val) + '"' + (String(value == null ? '' : value) === String(val) ? ' selected' : '') + '>' + escapeHtml(lab) + '</option>';
    }).join('') + '</select>';
  } else {
    const step = type === 'number' ? ' step="any" min="0" inputmode="decimal"' : '';
    control = '<input id="' + id + '" name="' + name + '" type="' + type + '"' + step +
      ' value="' + escapeHtml(value == null ? '' : value) + '"' + (required ? ' required' : '') + '>';
  }
  return '<div class="field"><label for="' + id + '">' + escapeHtml(label) + '</label>' + control +
    (hint ? '<div class="hint">' + escapeHtml(hint) + '</div>' : '') + '</div>';
}

function tagsHtml(currentDescription) {
  const current = String(currentDescription || '');
  return TAG_GROUPS.map(([group, tags]) =>
    '<div class="tag-group"><strong>' + escapeHtml(group) + '</strong><div class="tag-list">' +
    tags.map((tag) => '<button type="button" class="tag' + (current.includes(tag) ? ' selected' : '') +
      '" data-action="toggle-tag" data-tag="' + escapeHtml(tag) + '">' + escapeHtml(tag) + '</button>').join('') +
    '</div></div>').join('') +
    '<div class="hint">Toque nas tags para montar a descrição. O campo acima continua livre para digitar.</div>';
}

function vehicleOptions(selectedId) {
  return state.data.vehicles.map((v) => ({ value: v.id, label: vehicleName(v) }));
}

function render() {
  const app = el('app');
  if (!app) return;
  document.querySelectorAll('.bottom-nav button').forEach((button) => {
    button.classList.toggle('active', button.dataset.view === state.view);
  });
  if (state.view === 'history') app.innerHTML = renderHistory();
  else if (state.view === 'scheduled') app.innerHTML = renderScheduled();
  else if (state.view === 'fuel') app.innerHTML = renderFuel();
  else if (state.view === 'reports') app.innerHTML = renderReports();
  else if (state.view === 'more') app.innerHTML = renderMore();
  else app.innerHTML = renderHome();
  renderSyncButton();
  renderBanner();
}

function openModal(title, description, bodyHtml) {
  el('modalRoot').innerHTML =
    '<div class="modal-backdrop" data-action="backdrop"><div class="modal" role="dialog" aria-modal="true" aria-label="' + escapeHtml(title) + '">' +
    '<div class="modal-head"><div><h2>' + escapeHtml(title) + '</h2>' +
    (description ? '<p>' + escapeHtml(description) + '</p>' : '') + '</div>' +
    '<button type="button" class="close-button" data-action="close-modal" aria-label="Fechar">×</button></div>' +
    bodyHtml + '</div></div>';
  const first = el('modalRoot').querySelector('input, select, textarea, button:not(.close-button)');
  // No celular, focar automaticamente abre o teclado e desloca a folha do
  // formulário; o toque seguinte pode cair no fundo e fechar a tela.
  // Só foca sozinho onde há mouse/teclado físico.
  if (first && window.matchMedia && window.matchMedia('(pointer: fine)').matches) first.focus();
}

function closeModal() { el('modalRoot').innerHTML = ''; }

function formShell(formId, fieldsHtml, submitLabel, extraAttrs) {
  return '<form id="' + formId + '" class="form-grid" ' + (extraAttrs || '') + '>' + fieldsHtml +
    '<div class="form-actions"><button type="submit" class="btn">' + escapeHtml(submitLabel) + '</button>' +
    '<button type="button" class="btn ghost" data-action="close-modal">Cancelar</button></div></form>';
}

function openVehicleForm(vehicle) {
  const v = vehicle || {};
  openModal(vehicle ? 'Editar veículo' : 'Cadastrar veículo', '',
    formShell('vehicleForm',
      fieldHtml('marca', 'Marca', 'text', true, null, v.marca || '') +
      fieldHtml('modelo', 'Modelo', 'text', true, null, v.modelo || '') +
      fieldHtml('ano', 'Ano de fabricação', 'number', false, null, v.ano == null ? '' : v.ano) +
      fieldHtml('versao', 'Versão', 'text', false, null, v.versao || '') +
      fieldHtml('motorizacao', 'Motorização', 'text', false, null, v.motorizacao || '') +
      fieldHtml('kmAtual', 'Quilometragem atual (km)', 'number', false, null, v.kmAtual == null ? '' : v.kmAtual),
      'Salvar veículo', 'data-id="' + escapeHtml(v.id || '') + '"'));
}

function openKmForm(vehicle) {
  openModal('Atualizar quilometragem', vehicleName(vehicle),
    formShell('kmForm',
      fieldHtml('kmAtual', 'Quilometragem atual (km)', 'number', true, null, vehicle.kmAtual == null ? '' : vehicle.kmAtual,
        'Serve para o aviso de manutenção por quilometragem (faltando 500 km).'),
      'Salvar', 'data-id="' + escapeHtml(vehicle.id) + '"'));
}

function openMaintenanceForm(maintenance, prefill) {
  const m = maintenance || prefill || {};
  const selectedVehicle = m.veiculoId || (state.data.vehicles[0] && state.data.vehicles[0].id) || '';
  openModal(maintenance ? 'Editar manutenção' : 'Registrar manutenção', '',
    formShell('maintenanceForm',
      fieldHtml('veiculoId', 'Veículo', 'select', true, vehicleOptions(selectedVehicle), selectedVehicle) +
      fieldHtml('data', 'Data do serviço', 'date', true, null, m.data || todayISO()) +
      fieldHtml('km', 'Quilometragem (km)', 'number', false, null, m.km == null ? '' : m.km) +
      fieldHtml('descricao', 'Descrição', 'textarea', true, null, m.descricao || '') +
      '<div>' + tagsHtml(m.descricao || '') + '</div>' +
      fieldHtml('custoPecas', 'Custo das peças (R$)', 'number', false, null, m.custoPecas == null ? '' : m.custoPecas) +
      fieldHtml('custoMaoObra', 'Custo da mão de obra (R$)', 'number', false, null, m.custoMaoObra == null ? '' : m.custoMaoObra) +
      fieldHtml('oficina', 'Oficina', 'text', false, null, m.oficina || '') +
      fieldHtml('observacoes', 'Observações', 'textarea', false, null, m.observacoes || ''),
      'Salvar manutenção',
      'data-id="' + escapeHtml((maintenance && maintenance.id) || '') + '" data-scheduled-id="' + escapeHtml(m.scheduledId || '') + '"'));
}

function openScheduledForm(scheduled) {
  const s = scheduled || {};
  const selectedVehicle = s.veiculoId || (state.data.vehicles[0] && state.data.vehicles[0].id) || '';
  openModal(scheduled ? 'Editar próxima manutenção' : 'Agendar próxima manutenção',
    'Informe data, quilometragem ou os dois.',
    formShell('scheduledForm',
      fieldHtml('veiculoId', 'Veículo', 'select', true, vehicleOptions(selectedVehicle), selectedVehicle) +
      fieldHtml('descricao', 'Descrição', 'textarea', true, null, s.descricao || '') +
      '<div>' + tagsHtml(s.descricao || '') + '</div>' +
      fieldHtml('dataPrevista', 'Data prevista', 'date', false, null, s.dataPrevista || '') +
      fieldHtml('kmPrevista', 'Quilometragem prevista (km)', 'number', false, null, s.kmPrevista == null ? '' : s.kmPrevista) +
      fieldHtml('observacoes', 'Observações', 'textarea', false, null, s.observacoes || ''),
      'Salvar agendamento', 'data-id="' + escapeHtml(s.id || '') + '"'));
}


function openFuelForm(fuel) {
  const f = fuel || {};
  const selectedVehicle = f.veiculoId || (state.data.vehicles[0] && state.data.vehicles[0].id) || '';
  openModal(fuel ? 'Editar abastecimento' : 'Registrar abastecimento', 'Informe o valor total ou litros e preço por litro.',
    formShell('fuelForm',
      fieldHtml('veiculoId', 'Veículo', 'select', true, vehicleOptions(selectedVehicle), selectedVehicle) +
      fieldHtml('data', 'Data do abastecimento', 'date', true, null, f.data || todayISO()) +
      fieldHtml('tipo', 'Combustível', 'select', true, ['Gasolina comum', 'Gasolina aditivada', 'Etanol', 'Diesel', 'GNV', 'Outro'], f.tipo || 'Gasolina comum') +
      fieldHtml('valorTotal', 'Valor total pago (R$)', 'number', false, null, f.valorTotal == null ? '' : f.valorTotal) +
      fieldHtml('litros', 'Litros abastecidos', 'number', false, null, f.litros == null ? '' : f.litros) +
      fieldHtml('precoLitro', 'Preço por litro (R$)', 'number', false, null, f.precoLitro == null ? '' : f.precoLitro) +
      fieldHtml('km', 'Quilometragem (km)', 'number', false, null, f.km == null ? '' : f.km) +
      fieldHtml('posto', 'Posto', 'text', false, null, f.posto || '') +
      fieldHtml('observacoes', 'Observações', 'textarea', false, null, f.observacoes || ''),
      'Salvar abastecimento', 'data-id="' + escapeHtml(f.id || '') + '"'));
}

function confirmDelete(title, text, action, id) {
  openModal(title, text,
    '<div class="form-actions"><button type="button" class="btn danger" data-action="' + action + '" data-id="' + escapeHtml(id) + '">Excluir</button>' +
    '<button type="button" class="btn ghost" data-action="close-modal">Cancelar</button></div>');
}

function upsert(collection, id, values) {
  const now = new Date().toISOString();
  if (id) {
    const item = state.data[collection].find((x) => x.id === id);
    if (item) { Object.assign(item, values, { updatedAt: now }); return item; }
  }
  const item = { id: makeId(), createdAt: now, updatedAt: now, ...values };
  state.data[collection].push(item);
  return item;
}

function exportJson() {
  const payload = normalizeData(state.data);
  const blob = new Blob([JSON.stringify(payload, null, 2) + '\n'], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'autocare-backup-' + todayISO() + '.json';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast('Backup exportado sem token.');
}

function navigate(view) {
  state.view = view;
  render();
  window.scrollTo({ top: 0 });
}

function toggleTag(button) {
  const form = button.closest('form');
  const textarea = form && form.querySelector('textarea[name="descricao"]');
  if (!textarea) return;
  const tag = button.dataset.tag;
  const parts = textarea.value.split(',').map((p) => p.trim()).filter(Boolean);
  const index = parts.indexOf(tag);
  if (index >= 0) parts.splice(index, 1);
  else parts.push(tag);
  textarea.value = parts.join(', ');
  button.classList.toggle('selected', index < 0);
  textarea.focus();
}

function handleAction(action, target) {
  if (typeof window !== 'undefined' && window.AppPrefs && window.AppPrefs.handleAction(action, target)) return;
  const id = target.dataset.id;
  switch (action) {
    case 'close-modal': closeModal(); break;
    case 'backdrop': if (target.classList.contains('modal-backdrop')) closeModal(); break;
    case 'open-settings': navigate('more'); break;
    case 'retry-sync':
      if (state.pending) saveRemote(false); else loadRemote({ force: true });
      break;
    case 'conflict-server': resolveConflictUseServer(); break;
    case 'conflict-local': resolveConflictKeepLocal(); break;
    case 'new-vehicle': openVehicleForm(null); break;
    case 'edit-vehicle': openVehicleForm(vehicleById(id)); break;
    case 'update-km': { const v = vehicleById(id); if (v) openKmForm(v); break; }
    case 'delete-vehicle':
      confirmDelete('Excluir veículo?', 'As manutenções e agendamentos dele continuam no histórico, sem veículo vinculado.', 'confirm-delete-vehicle', id);
      break;
    case 'confirm-delete-vehicle':
      state.data.vehicles = state.data.vehicles.filter((v) => v.id !== id);
      closeModal(); markChanged(); showToast('Veículo excluído.');
      break;
    case 'new-maintenance':
      if (!state.data.vehicles.length) { openVehicleForm(null); showToast('Cadastre o veículo primeiro.'); }
      else openMaintenanceForm(null);
      break;
    case 'edit-maintenance':
      openMaintenanceForm(state.data.maintenances.find((m) => m.id === id));
      break;
    case 'delete-maintenance':
      confirmDelete('Excluir manutenção?', 'Ela sai do histórico e dos relatórios.', 'confirm-delete-maintenance', id);
      break;
    case 'confirm-delete-maintenance':
      state.data.maintenances = state.data.maintenances.filter((m) => m.id !== id);
      closeModal(); markChanged(); showToast('Manutenção excluída.');
      break;
    case 'new-scheduled':
      if (!state.data.vehicles.length) { openVehicleForm(null); showToast('Cadastre o veículo primeiro.'); }
      else openScheduledForm(null);
      break;
    case 'edit-scheduled':
      openScheduledForm(state.data.scheduled.find((s) => s.id === id));
      break;
    case 'delete-scheduled':
      confirmDelete('Excluir agendamento?', 'A próxima manutenção agendada será removida.', 'confirm-delete-scheduled', id);
      break;
    case 'confirm-delete-scheduled':
      state.data.scheduled = state.data.scheduled.filter((s) => s.id !== id);
      closeModal(); markChanged(); showToast('Agendamento excluído.');
      break;
    case 'complete-scheduled': {
      const s = state.data.scheduled.find((x) => x.id === id);
      if (s) openMaintenanceForm(null, {
        veiculoId: s.veiculoId, descricao: s.descricao, data: todayISO(),
        km: s.kmPrevista, observacoes: s.observacoes || '', scheduledId: s.id
      });
      break;
    }
    case 'open-fuel': navigate('fuel'); break;
    case 'new-fuel':
      if (!state.data.vehicles.length) { openVehicleForm(null); showToast('Cadastre o veículo primeiro.'); }
      else openFuelForm(null);
      break;
    case 'edit-fuel': openFuelForm(state.data.fuel.find((f) => f.id === id)); break;
    case 'delete-fuel':
      confirmDelete('Excluir abastecimento?', 'Ele sai do histórico de combustível e dos totais.', 'confirm-delete-fuel', id);
      break;
    case 'confirm-delete-fuel':
      state.data.fuel = state.data.fuel.filter((f) => f.id !== id);
      closeModal(); markChanged(); showToast('Abastecimento excluído.');
      break;
    case 'toggle-tag': toggleTag(target); break;
    case 'report-preset': {
      const preset = target.dataset.preset;
      const today = new Date(todayISO() + 'T00:00:00');
      const iso = (d) => d.toISOString().slice(0, 10);
      state.report.preset = preset;
      if (preset === '30d') { const d = new Date(today); d.setDate(d.getDate() - 30); state.report.start = iso(d); state.report.end = todayISO(); }
      else if (preset === '6m') { const d = new Date(today); d.setMonth(d.getMonth() - 6); state.report.start = iso(d); state.report.end = todayISO(); }
      else if (preset === 'year') { state.report.start = todayISO().slice(0, 4) + '-01-01'; state.report.end = todayISO(); }
      else { state.report.start = ''; state.report.end = ''; }
      render();
      break;
    }
    case 'export': exportJson(); break;
    case 'import': { const input = el('importFile'); if (input) input.click(); break; }
    case 'remove-token':
      if (state.config) { state.config.token = ''; state.config.cloudEnabled = false; storageSet(CONFIG_KEY, state.config); }
      setSync('local', 'Só neste telefone');
      render();
      showToast('Token removido deste aparelho. Os dados continuam aqui.');
      break;
    default: break;
  }
}

function formValues(form) {
  const values = {};
  new FormData(form).forEach((value, key) => { values[key] = typeof value === 'string' ? value.trim() : value; });
  return values;
}

function cloudEnabled() {
  return Boolean(state.config && state.config.cloudEnabled && state.config.owner && state.config.repo && state.config.token);
}

function handleSubmit(event) {
  const form = event.target;
  if (!form || !form.id) return;
  event.preventDefault();
  const values = formValues(form);

  if (form.id === 'vehicleForm') {
    upsert('vehicles', form.dataset.id || null, {
      marca: values.marca, modelo: values.modelo, ano: toNumber(values.ano),
      versao: values.versao, motorizacao: values.motorizacao, kmAtual: toNumber(values.kmAtual)
    });
    closeModal(); markChanged(); showToast('Veículo salvo.');
  } else if (form.id === 'kmForm') {
    const vehicle = vehicleById(form.dataset.id);
    if (vehicle) { vehicle.kmAtual = toNumber(values.kmAtual); vehicle.updatedAt = new Date().toISOString(); }
    closeModal(); markChanged(); showToast('Quilometragem atualizada.');
  } else if (form.id === 'maintenanceForm') {
    const km = toNumber(values.km);
    upsert('maintenances', form.dataset.id || null, {
      veiculoId: values.veiculoId, data: values.data, km,
      descricao: values.descricao, custoPecas: toNumber(values.custoPecas),
      custoMaoObra: toNumber(values.custoMaoObra), oficina: values.oficina,
      observacoes: values.observacoes
    });
    const vehicle = vehicleById(values.veiculoId);
    if (vehicle && km != null && (vehicle.kmAtual == null || km > vehicle.kmAtual)) {
      vehicle.kmAtual = km; vehicle.updatedAt = new Date().toISOString();
    }
    if (form.dataset.scheduledId) {
      state.data.scheduled = state.data.scheduled.filter((s) => s.id !== form.dataset.scheduledId);
    }
    closeModal(); markChanged(); showToast('Manutenção salva.');
  } else if (form.id === 'scheduledForm') {
    if (!values.dataPrevista && !values.kmPrevista) {
      showToast('Informe a data prevista, a quilometragem prevista ou os dois.');
      return;
    }
    upsert('scheduled', form.dataset.id || null, {
      veiculoId: values.veiculoId, descricao: values.descricao,
      dataPrevista: values.dataPrevista || '', kmPrevista: toNumber(values.kmPrevista),
      observacoes: values.observacoes, status: 'Pendente'
    });
    closeModal(); markChanged(); showToast('Próxima manutenção agendada.');
  } else if (form.id === 'fuelForm') {
    const litros = toNumber(values.litros);
    const precoLitro = toNumber(values.precoLitro);
    let valorTotal = toNumber(values.valorTotal);
    if (valorTotal == null && litros != null && precoLitro != null) valorTotal = Math.round(litros * precoLitro * 100) / 100;
    if (valorTotal == null) { showToast('Informe o valor total ou litros e preço por litro.'); return; }
    const km = toNumber(values.km);
    upsert('fuel', form.dataset.id || null, {
      veiculoId: values.veiculoId, data: values.data, tipo: values.tipo,
      valorTotal, litros, precoLitro, km, posto: values.posto, observacoes: values.observacoes
    });
    const vehicle = vehicleById(values.veiculoId);
    if (vehicle && km != null && (vehicle.kmAtual == null || km > vehicle.kmAtual)) {
      vehicle.kmAtual = km; vehicle.updatedAt = new Date().toISOString();
    }
    closeModal(); markChanged(); showToast('Abastecimento salvo.');
  } else if (form.id === 'reportForm') {
    state.report.start = values.start || '';
    state.report.end = values.end || '';
    if (values.veiculoId) state.report.veiculoId = values.veiculoId;
    state.report.preset = 'custom';
    render();
  } else if (form.id === 'settingsForm') {
    const previous = state.config || {};
    const enableCloud = Boolean(form.querySelector('input[name="cloudEnabled"]') &&
      form.querySelector('input[name="cloudEnabled"]').checked);
    state.config = {
      owner: values.owner || previous.owner || '',
      repo: values.repo || previous.repo || 'autocare-dados',
      branch: values.branch || 'main',
      path: values.path || 'dados.json',
      recorderName: values.recorderName || '',
      token: values.token || previous.token || '',
      cloudEnabled: enableCloud
    };
    storageSet(CONFIG_KEY, state.config);
    if (!enableCloud) {
      state.pending = null; savePending(); saveCache();
      setSync('local', 'Só neste telefone');
      render();
      showToast('Dados salvos só neste telefone.');
    } else if (!state.config.owner || !state.config.repo || !state.config.token) {
      showToast('Para ativar a nuvem, preencha usuário, repositório e token.');
      render();
    } else {
      const localEmpty = !state.data.vehicles.length && !state.data.maintenances.length && !state.data.scheduled.length && !state.data.fuel.length;
      if (localEmpty && !state.sha) {
        loadRemote({ force: true }).then(() => render());
      } else {
        state.pending = { data: clone(state.data), baseSha: state.sha, savedAt: new Date().toISOString() };
        savePending();
        saveRemote(false).then(() => render());
      }
      showToast('Nuvem ativada. Sincronizando com o GitHub…');
    }
  }
}

function handleImportFile(file) {
  if (!file) return;
  file.text().then((text) => {
    const imported = normalizeData(JSON.parse(text));
    openModal('Importar backup?', 'Os dados atuais serão substituídos pelos do arquivo: ' +
      imported.vehicles.length + ' veículo(s), ' + imported.maintenances.length +
      ' manutenção(ões), ' + imported.scheduled.length + ' agendamento(s) e ' + imported.fuel.length + ' abastecimento(s).',
      '<div class="form-actions"><button type="button" class="btn" id="confirmImport">Importar e substituir</button>' +
      '<button type="button" class="btn ghost" data-action="close-modal">Cancelar</button></div>');
    el('confirmImport').addEventListener('click', () => {
      state.data = imported;
      closeModal(); markChanged(); showToast('Backup importado.');
    });
  }).catch(() => showToast('Não consegui ler esse arquivo. Confira se é um backup JSON do AutoCare.'));
}

function init() {
  loadLocalState();
  render();
  document.querySelectorAll('.bottom-nav button').forEach((button) => {
    button.addEventListener('click', () => navigate(button.dataset.view));
  });
  el('syncButton').addEventListener('click', () => {
    if (cloudEnabled()) {
      if (state.pending) saveRemote(false); else loadRemote({ force: true });
    } else {
      navigate('more');
    }
  });
  // O fundo do formulário só fecha quando o toque começa e termina nele.
  // Se o toque começou num campo e o teclado deslocou a tela, o clique final
  // pode cair no fundo — isso não pode fechar o formulário.
  let pointerDownOnBackdrop = false;
  document.addEventListener('pointerdown', (event) => {
    pointerDownOnBackdrop = !!(event.target.classList &&
      event.target.classList.contains('modal-backdrop'));
  });
  document.addEventListener('click', (event) => {
    const target = event.target.closest('[data-action]');
    if (!target) return;
    if (target.dataset.action === 'backdrop' &&
        (event.target !== target || !pointerDownOnBackdrop)) return;
    handleAction(target.dataset.action, target);
  });
  document.addEventListener('submit', handleSubmit);
  document.addEventListener('change', (event) => {
    if (event.target && event.target.id === 'importFile') {
      handleImportFile(event.target.files && event.target.files[0]);
      event.target.value = '';
    }
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeModal();
  });
  window.addEventListener('online', () => {
    if (cloudEnabled() && state.pending) saveRemote(false);
    checkNotifications();
  });
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(() => { /* offline opcional */ });
  }
  if (window.AppPrefs) {
    window.AppPrefs.init({
      getAlerts: () => autocareAlerts(),
      onChange: () => render(),
      toast: showToast
    });
  }
  if (cloudEnabled()) {
    if (state.pending) saveRemote(false);
    else loadRemote({ silent: true });
  }
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { normalizeData, emptyData, encodeBase64Utf8, decodeBase64Utf8, escapeHtml, isConflictStatus, TAG_GROUPS, scheduledAlert, autocareAlerts, state };
}
