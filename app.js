(() => {
  'use strict';

  const config = window.BP_SUPABASE_CONFIG || {};
  const supabaseUrl = typeof config.url === 'string' ? config.url.replace(/\/$/, '') : '';
  const publishableKey = typeof config.publishableKey === 'string' ? config.publishableKey.trim() : '';
  const configured = isValidConfig(supabaseUrl, publishableKey);

  const productList = document.querySelector('#product-list');
  const managerList = document.querySelector('#manager-list');
  const managerDialog = document.querySelector('#manager-dialog');
  const productForm = document.querySelector('#product-form');
  const loginForm = document.querySelector('#login-form');
  const mfaForm = document.querySelector('#mfa-form');
  const adminPanel = document.querySelector('#admin-panel');
  const configError = document.querySelector('#config-error');
  const loginError = document.querySelector('#login-error');
  const mfaError = document.querySelector('#mfa-error');
  const formError = document.querySelector('#form-error');
  const statusNote = document.querySelector('#storage-status');
  const formTitle = document.querySelector('#form-title');
  const productCount = document.querySelector('#product-count');
  const managerCount = document.querySelector('#manager-count');
  const loginButton = document.querySelector('#login-submit');
  const mfaButton = document.querySelector('#mfa-submit');
  const saveButton = document.querySelector('#save-product');
  const mfaSetup = document.querySelector('#mfa-setup');
  const fields = {
    email: document.querySelector('#admin-email'),
    password: document.querySelector('#admin-password'),
    code: document.querySelector('#mfa-code'),
    name: document.querySelector('#product-name'),
    description: document.querySelector('#product-description'),
    price: document.querySelector('#product-price'),
    url: document.querySelector('#product-link'),
  };

  let products = [];
  let managerProducts = [];
  let authSession = null;
  let pendingMfa = null;
  let editingId = null;
  let idleTimer = null;
  const adminIdleLimit = 15 * 60 * 1000;

  function isValidConfig(url, key) {
    if (!url || !key) return false;
    try {
      const parsed = new URL(url);
      return parsed.protocol === 'https:' && parsed.hostname.endsWith('.supabase.co');
    } catch {
      return false;
    }
  }

  function parseJwt(token) {
    try {
      const part = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
      return JSON.parse(atob(part.padEnd(Math.ceil(part.length / 4) * 4, '=')));
    } catch {
      return {};
    }
  }

  async function readResponse(response) {
    const raw = await response.text();
    let result = null;
    if (raw) {
      try { result = JSON.parse(raw); }
      catch { result = { message: 'Resposta inválida do serviço.' }; }
    }
    if (!response.ok) {
      const message = result?.msg || result?.message || result?.error_description || result?.error || `Falha de comunicação (${response.status}).`;
      throw new Error(message);
    }
    return result;
  }

  async function authRequest(path, { method = 'GET', token = '', body } = {}) {
    const headers = { apikey: publishableKey, Accept: 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await fetch(`${supabaseUrl}/auth/v1${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
    });
    return readResponse(response);
  }

  async function dataRequest(path, { method = 'GET', token = '', body, prefer = '' } = {}) {
    const headers = { apikey: publishableKey, Accept: 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (prefer) headers.Prefer = prefer;
    const response = await fetch(`${supabaseUrl}/rest/v1/${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
    });
    return readResponse(response);
  }

  function isSecondFactorSession(session) {
    return Boolean(session?.access_token && parseJwt(session.access_token).aal === 'aal2');
  }

  async function confirmAdmin(accessToken) {
    const result = await dataRequest('rpc/is_store_admin', {
      method: 'POST',
      token: accessToken,
      body: {},
    });
    return result === true;
  }

  async function requireFreshAdminSession() {
    if (!authSession?.access_token || !isSecondFactorSession(authSession)) {
      throw new Error('Entre novamente com senha e código autenticador.');
    }
    const claims = parseJwt(authSession.access_token);
    if (Number(claims.exp || 0) * 1000 < Date.now() + 45000) {
      if (!authSession.refresh_token) throw new Error('Sessão expirada. Entre novamente.');
      authSession = await authRequest('/token?grant_type=refresh_token', {
        method: 'POST',
        body: { refresh_token: authSession.refresh_token },
      });
      if (!isSecondFactorSession(authSession)) {
        authSession = null;
        throw new Error('A sessão precisa de uma nova verificação em duas etapas. Entre novamente.');
      }
    }
    if (!(await confirmAdmin(authSession.access_token))) {
      authSession = null;
      throw new Error('Esta conta não está autorizada a administrar a vitrine.');
    }
    scheduleIdleLock();
    return authSession.access_token;
  }

  function clearIdleLock() {
    if (idleTimer !== null) clearTimeout(idleTimer);
    idleTimer = null;
  }

  function scheduleIdleLock() {
    clearIdleLock();
    if (!authSession || adminPanel.hidden) return;
    idleTimer = setTimeout(() => {
      const token = authSession?.access_token;
      clearIdleLock();
      if (token) authRequest('/logout?scope=local', { method: 'POST', token }).catch(() => {});
      authSession = null;
      pendingMfa = null;
      managerProducts = [];
      managerList.replaceChildren();
      managerCount.textContent = '0';
      closeForm();
      adminPanel.hidden = true;
      mfaForm.hidden = true;
      loginForm.hidden = false;
      fields.password.value = '';
      fields.code.value = '';
      hideMfaSetup();
      statusNote.textContent = 'Sessão encerrada após 15 minutos sem atividade. Entre novamente para editar.';
    }, adminIdleLimit);
  }

  function formatPrice(value) {
    const amount = Number(value);
    if (amount === 0) return 'Grátis';
    return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(amount);
  }

  function safeUrl(value) {
    try {
      const url = new URL(value.trim());
      return ['http:', 'https:'].includes(url.protocol) ? url.href : null;
    } catch {
      return null;
    }
  }

  function setError(element, message) {
    element.textContent = message;
    element.hidden = !message;
  }

  function setBusy(button, busy, busyText) {
    if (busy) {
      button.dataset.originalText = button.textContent;
      button.textContent = busyText;
      button.disabled = true;
    } else {
      button.textContent = button.dataset.originalText || button.textContent;
      button.disabled = false;
      delete button.dataset.originalText;
    }
  }

  function showEmptyState(message, detail) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    const icon = document.createElement('span');
    icon.className = 'empty-icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = '✦';
    const title = document.createElement('h3');
    title.textContent = message;
    const description = document.createElement('p');
    description.textContent = detail;
    empty.append(icon, title, description);
    productList.append(empty);
  }

  function addArrowIcon() {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'M3 8h9M8 3l5 5-5 5');
    svg.append(path);
    return svg;
  }

  function renderProducts() {
    productList.replaceChildren();
    productCount.textContent = String(products.length);
    if (products.length === 0) {
      showEmptyState('Seu catálogo começa aqui', 'Os produtos cadastrados aparecerão aqui para todos os visitantes.');
      return;
    }

    products.forEach((product) => {
      const card = document.createElement('article');
      card.className = 'product-card';
      const top = document.createElement('div');
      top.className = 'product-card-top';
      const title = document.createElement('h3');
      title.textContent = product.name;
      const price = document.createElement('span');
      price.className = 'product-price';
      price.textContent = formatPrice(product.price);
      top.append(title, price);

      const description = document.createElement('p');
      description.className = 'product-description';
      description.textContent = product.description;
      const link = document.createElement('a');
      link.className = 'product-link';
      const href = safeUrl(product.download_url);
      link.append(document.createTextNode('Acessar / baixar'), addArrowIcon());
      if (href) {
        link.href = href;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
      } else {
        link.removeAttribute('href');
        link.setAttribute('aria-disabled', 'true');
        link.textContent = 'Link indisponível';
      }
      card.append(top, description, link);
      productList.append(card);
    });
  }

  async function loadPublicProducts() {
    if (!configured) {
      products = [];
      productList.replaceChildren();
      productCount.textContent = '0';
      showEmptyState('Banco em nuvem ainda não configurado', 'Configure a conexão Supabase para ativar o catálogo compartilhado.');
      return;
    }
    try {
      const query = 'products?select=id,name,description,price,download_url&is_published=eq.true&order=created_at.desc&limit=100';
      products = await dataRequest(query);
      renderProducts();
    } catch {
      products = [];
      productList.replaceChildren();
      productCount.textContent = '0';
      showEmptyState('Catálogo temporariamente indisponível', 'Tente novamente em alguns instantes.');
    }
  }

  async function loadManagerProducts() {
    const token = await requireFreshAdminSession();
    const query = 'products?select=id,name,description,price,download_url,is_published,created_at&order=created_at.desc&limit=100';
    managerProducts = await dataRequest(query, { token });
    renderManagerList();
  }

  function renderManagerList() {
    managerList.replaceChildren();
    managerCount.textContent = String(managerProducts.length);
    if (managerProducts.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'manager-empty';
      empty.textContent = 'Nenhum produto cadastrado ainda.';
      managerList.append(empty);
      return;
    }

    managerProducts.forEach((product) => {
      const row = document.createElement('div');
      row.className = 'manager-row';
      const info = document.createElement('div');
      info.className = 'manager-row-info';
      const name = document.createElement('p');
      name.className = 'manager-row-name';
      name.textContent = product.name;
      const price = document.createElement('p');
      price.className = 'manager-row-price';
      price.textContent = `${formatPrice(product.price)}${product.is_published ? '' : ' · Rascunho'}`;
      info.append(name, price);

      const actions = document.createElement('div');
      actions.className = 'manager-row-actions';
      const edit = document.createElement('button');
      edit.className = 'row-action';
      edit.type = 'button';
      edit.textContent = 'Editar';
      edit.addEventListener('click', () => openForm(product));
      const remove = document.createElement('button');
      remove.className = 'row-action delete';
      remove.type = 'button';
      remove.textContent = 'Excluir';
      remove.addEventListener('click', () => removeProduct(product));
      actions.append(edit, remove);
      row.append(info, actions);
      managerList.append(row);
    });
  }

  function hideMfaSetup() {
    mfaSetup.hidden = true;
    document.querySelector('#mfa-qr').removeAttribute('src');
    document.querySelector('#mfa-secret').textContent = '';
    document.querySelector('#mfa-title').textContent = 'Verificação em duas etapas';
    document.querySelector('#mfa-instructions').textContent = 'Digite o código de seis dígitos do seu aplicativo autenticador.';
  }

  async function startMfaChallenge(factor, enrollment = null) {
    const challenge = await authRequest(`/factors/${encodeURIComponent(factor.id)}/challenge`, {
      method: 'POST',
      token: authSession.access_token,
      body: {},
    });
    pendingMfa = { factorId: factor.id, challengeId: challenge.id };
    loginForm.hidden = true;
    adminPanel.hidden = true;
    mfaForm.hidden = false;
    fields.code.value = '';
    setError(mfaError, '');
    if (enrollment) {
      document.querySelector('#mfa-title').textContent = 'Configure seu autenticador';
      document.querySelector('#mfa-instructions').textContent = 'Escaneie este QR code e confirme o código gerado pelo aplicativo.';
      const qrCode = enrollment.totp.qr_code;
      document.querySelector('#mfa-qr').src = qrCode.startsWith('data:')
        ? qrCode
        : `data:image/svg+xml;utf-8,${encodeURIComponent(qrCode)}`;
      document.querySelector('#mfa-secret').textContent = enrollment.totp.secret;
      mfaSetup.hidden = false;
    } else {
      hideMfaSetup();
    }
    fields.code.focus();
  }

  async function beginMfa() {
    const user = await authRequest('/user', { token: authSession.access_token });
    const factors = user?.factors || user?.user?.factors || [];
    const verifiedFactor = factors.find((factor) => factor.factor_type === 'totp' && factor.status === 'verified');
    const unverifiedFactors = factors.filter((factor) => factor.factor_type === 'totp' && factor.status === 'unverified');
    for (const factor of unverifiedFactors) {
      await authRequest(`/factors/${encodeURIComponent(factor.id)}`, {
        method: 'DELETE',
        token: authSession.access_token,
      });
    }
    if (verifiedFactor) {
      await startMfaChallenge(verifiedFactor);
      return;
    }
    const enrollment = await authRequest('/factors', {
      method: 'POST',
      token: authSession.access_token,
      body: { factor_type: 'totp', friendly_name: 'Bot Paneleiro admin' },
    });
    await startMfaChallenge(enrollment, enrollment);
  }

  async function finishAdminLogin(session) {
    if (!isSecondFactorSession(session)) throw new Error('A verificação em duas etapas não foi concluída.');
    authSession = session;
    if (!(await confirmAdmin(authSession.access_token))) {
      await authRequest('/logout?scope=local', { method: 'POST', token: authSession.access_token }).catch(() => {});
      authSession = null;
      throw new Error('Esta conta não está autorizada a administrar a vitrine.');
    }
    pendingMfa = null;
    loginForm.hidden = true;
    mfaForm.hidden = true;
    hideMfaSetup();
    adminPanel.hidden = false;
    fields.password.value = '';
    fields.code.value = '';
    statusNote.textContent = 'Banco em nuvem conectado. A edição está autenticada em duas etapas.';
    await loadManagerProducts();
    scheduleIdleLock();
  }

  function openForm(product = null) {
    editingId = product?.id || null;
    formTitle.textContent = product ? 'Editar produto' : 'Novo produto';
    fields.name.value = product?.name || '';
    fields.description.value = product?.description || '';
    fields.price.value = product ? Number(product.price).toFixed(2) : '';
    fields.url.value = product?.download_url || '';
    setError(formError, '');
    productForm.hidden = false;
    fields.name.focus();
    productForm.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  function closeForm() {
    productForm.reset();
    productForm.hidden = true;
    editingId = null;
    setError(formError, '');
  }

  async function refreshAfterChange() {
    await loadManagerProducts();
    await loadPublicProducts();
  }

  async function removeProduct(product) {
    if (!window.confirm(`Excluir “${product.name}” do catálogo em nuvem?`)) return;
    const button = document.activeElement;
    try {
      const token = await requireFreshAdminSession();
      await dataRequest(`products?id=eq.${encodeURIComponent(product.id)}`, {
        method: 'DELETE',
        token,
        prefer: 'return=minimal',
      });
      await refreshAfterChange();
    } catch (error) {
      if (button?.matches?.('button')) setError(formError, error.message);
      else statusNote.textContent = error.message;
    }
  }

  document.querySelector('#open-manager').addEventListener('click', () => {
    configError.hidden = configured;
    if (!configured) {
      configError.textContent = 'A conexão com o banco ainda não foi configurada. Preencha a URL e a chave pública do Supabase em config.js.';
    }
    loginForm.hidden = Boolean(authSession);
    mfaForm.hidden = true;
    adminPanel.hidden = !authSession;
    managerDialog.showModal();
    if (authSession) loadManagerProducts().catch((error) => {
      authSession = null;
      adminPanel.hidden = true;
      loginForm.hidden = false;
      setError(loginError, error.message);
    });
  });

  document.querySelector('#close-manager').addEventListener('click', () => managerDialog.close());
  managerDialog.addEventListener('click', (event) => {
    if (event.target === managerDialog) managerDialog.close();
  });
  managerDialog.addEventListener('close', () => {
    clearIdleLock();
    closeForm();
    if (authSession?.access_token) {
      authRequest('/logout?scope=local', { method: 'POST', token: authSession.access_token }).catch(() => {});
    }
    authSession = null;
    pendingMfa = null;
    managerProducts = [];
    managerList.replaceChildren();
    managerCount.textContent = '0';
    loginForm.hidden = false;
    mfaForm.hidden = true;
    adminPanel.hidden = true;
    fields.password.value = '';
    fields.code.value = '';
    hideMfaSetup();
    setError(loginError, '');
    setError(mfaError, '');
    statusNote.textContent = 'Produtos salvos no banco em nuvem. A edição exige senha e código autenticador.';
  });

  loginForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    setError(loginError, '');
    if (!configured) {
      setError(configError, 'A conexão Supabase ainda não foi configurada.');
      return;
    }
    setBusy(loginButton, true, 'Verificando…');
    try {
      authSession = await authRequest('/token?grant_type=password', {
        method: 'POST',
        body: { email: fields.email.value.trim(), password: fields.password.value },
      });
      fields.password.value = '';
      if (!(await confirmAdmin(authSession.access_token))) {
        await authRequest('/logout?scope=local', { method: 'POST', token: authSession.access_token }).catch(() => {});
        authSession = null;
        throw new Error('Credenciais inválidas ou conta sem permissão de administrador.');
      }
      if (isSecondFactorSession(authSession)) {
        await finishAdminLogin(authSession);
      } else {
        await beginMfa();
      }
    } catch (error) {
      if (!pendingMfa) {
        if (authSession?.access_token) {
          await authRequest('/logout?scope=local', { method: 'POST', token: authSession.access_token }).catch(() => {});
        }
        authSession = null;
        fields.password.value = '';
        setError(loginError, error.message || 'Não foi possível entrar. Tente novamente.');
      } else {
        setError(mfaError, error.message || 'Não foi possível iniciar a verificação.');
      }
    } finally {
      setBusy(loginButton, false, '');
    }
  });

  mfaForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    setError(mfaError, '');
    const code = fields.code.value.trim();
    if (!/^\d{6}$/.test(code) || !pendingMfa || !authSession?.access_token) {
      setError(mfaError, 'Digite o código de seis dígitos do autenticador.');
      return;
    }
    setBusy(mfaButton, true, 'Conferindo…');
    try {
      const verified = await authRequest(`/factors/${encodeURIComponent(pendingMfa.factorId)}/verify`, {
        method: 'POST',
        token: authSession.access_token,
        body: { challenge_id: pendingMfa.challengeId, code },
      });
      await finishAdminLogin(verified);
    } catch (error) {
      fields.code.value = '';
      setError(mfaError, error.message || 'Código incorreto ou expirado. Tente novamente.');
      fields.code.focus();
    } finally {
      setBusy(mfaButton, false, '');
    }
  });

  document.querySelector('#cancel-mfa').addEventListener('click', async () => {
    if (authSession?.access_token) {
      await authRequest('/logout?scope=local', { method: 'POST', token: authSession.access_token }).catch(() => {});
    }
    authSession = null;
    pendingMfa = null;
    managerProducts = [];
    managerList.replaceChildren();
    managerCount.textContent = '0';
    clearIdleLock();
    mfaForm.hidden = true;
    loginForm.hidden = false;
    fields.password.value = '';
    fields.code.value = '';
    hideMfaSetup();
  });

  document.querySelector('#logout-button').addEventListener('click', async () => {
    if (authSession?.access_token) {
      await authRequest('/logout?scope=local', { method: 'POST', token: authSession.access_token }).catch(() => {});
    }
    authSession = null;
    pendingMfa = null;
    managerProducts = [];
    managerList.replaceChildren();
    managerCount.textContent = '0';
    clearIdleLock();
    adminPanel.hidden = true;
    loginForm.hidden = false;
    fields.password.value = '';
    setError(loginError, '');
  });

  document.querySelector('#add-product').addEventListener('click', () => openForm());
  document.querySelector('#cancel-form').addEventListener('click', closeForm);

  productForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    setError(formError, '');
    const price = Number(fields.price.value.replace(',', '.'));
    const url = safeUrl(fields.url.value);
    const name = fields.name.value.trim();
    const description = fields.description.value.trim();
    if (!url) {
      setError(formError, 'Informe um link válido começando com http:// ou https://.');
      fields.url.focus();
      return;
    }
    if (!Number.isFinite(price) || price < 0) {
      setError(formError, 'Informe um preço válido igual ou maior que zero.');
      fields.price.focus();
      return;
    }
    if (!name || name.length > 70 || !description || description.length > 240) {
      setError(formError, 'Preencha o nome e a descrição dentro dos limites indicados.');
      return;
    }

    setBusy(saveButton, true, 'Salvando…');
    try {
      const token = await requireFreshAdminSession();
      const body = { name, description, price, download_url: url };
      if (editingId) {
        await dataRequest(`products?id=eq.${encodeURIComponent(editingId)}`, {
          method: 'PATCH',
          token,
          body,
          prefer: 'return=representation',
        });
      } else {
        await dataRequest('products', {
          method: 'POST',
          token,
          body: { ...body, is_published: true },
          prefer: 'return=representation',
        });
      }
      await refreshAfterChange();
      closeForm();
    } catch (error) {
      setError(formError, error.message || 'Não foi possível salvar o produto.');
    } finally {
      setBusy(saveButton, false, '');
    }
  });

  ['pointerdown', 'keydown', 'touchstart'].forEach((eventName) => {
    document.addEventListener(eventName, () => {
      if (!adminPanel.hidden) scheduleIdleLock();
    }, { passive: true });
  });

  loadPublicProducts();
})();
