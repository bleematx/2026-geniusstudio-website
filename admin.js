/**
 * admin.js — Genius Studio Store Admin
 * Zero-database catalog manager backed directly by the GitHub Contents API.
 */
(function () {
  const REPO_OWNER = 'geniiius1';
  const REPO_NAME = '2026-geniusstudio-website';
  const REPO_BRANCH = 'main';
  const DATA_PATH = 'products.json';
  const API_BASE = `https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}`;
  const TOKEN_KEY = 'gs_admin_gh_token';

  const DEFAULT_CATEGORIES = [
    { id: 'photography', label: 'Photography' },
    { id: 'video-editing', label: 'Video Editing' },
    { id: 'graphic-design', label: 'Graphic Design' },
    { id: '3d-engineering', label: '3D & Engineering' },
    { id: 'ai', label: 'AI' },
    { id: 'productivity', label: 'Productivity' }
  ];

  // ── Application State ──
  const state = {
    mode: null, // 'github' | 'local'
    token: '',
    username: REPO_OWNER,
    catalog: null,          // current editable object
    originalSnapshot: '',   // JSON snapshot for dirty tracking
    fileSha: null,          // latest GitHub SHA of products.json
    pendingUploads: {},     // { 'poster/foo.webp': { base64, previewUrl, sizeKb } }
    isDirty: false,
    isPublishing: false,
    searchQuery: '',
    statusFilter: 'all',
    editingId: null,        // null when creating new product
    deletingId: null
  };

  // ── DOM References ──
  const el = {
    authSection: document.getElementById('admin-auth'),
    authForm: document.getElementById('admin-auth-form'),
    tokenInput: document.getElementById('gh-token-input'),
    tokenToggle: document.getElementById('gh-token-toggle'),
    rememberCheck: document.getElementById('gh-remember-check'),
    authError: document.getElementById('admin-auth-error'),
    authSubmit: document.getElementById('admin-auth-submit'),
    localPreviewBtn: document.getElementById('admin-local-preview-btn'),

    dashboard: document.getElementById('admin-dashboard'),
    connPill: document.getElementById('admin-conn-pill'),
    connText: document.getElementById('admin-conn-text'),
    metaText: document.getElementById('admin-meta-text'),
    addProductBtn: document.getElementById('admin-add-btn'),
    reloadBtn: document.getElementById('admin-reload-btn'),
    signOutBtn: document.getElementById('admin-signout-btn'),

    dirtyBar: document.getElementById('admin-dirty-bar'),
    dirtyText: document.getElementById('admin-dirty-text'),
    discardBtn: document.getElementById('admin-discard-btn'),
    publishBtn: document.getElementById('admin-publish-btn'),
    downloadJsonBtn: document.getElementById('admin-download-btn'),

    publishBanner: document.getElementById('admin-publish-banner'),
    publishBannerText: document.getElementById('admin-publish-banner-text'),
    publishCommitLink: document.getElementById('admin-publish-commit-link'),
    publishBannerClose: document.getElementById('admin-publish-banner-close'),

    statTotal: document.getElementById('stat-total'),
    statActive: document.getElementById('stat-active'),
    statOos: document.getElementById('stat-oos'),
    statHidden: document.getElementById('stat-hidden'),

    searchInput: document.getElementById('admin-search'),
    searchClear: document.getElementById('admin-search-clear'),
    statusFilterBtns: document.querySelectorAll('.admin-status-filter'),
    productList: document.getElementById('admin-product-list'),

    // Editor Modal
    editorModal: document.getElementById('editor-modal'),
    editorTitle: document.getElementById('editor-modal-title'),
    editorClose: document.getElementById('editor-close'),
    editorCancel: document.getElementById('editor-cancel'),
    editorForm: document.getElementById('editor-form'),
    edPosterDrop: document.getElementById('ed-poster-drop'),
    edPosterPreview: document.getElementById('ed-poster-preview'),
    edPosterFile: document.getElementById('ed-poster-file'),
    edPosterUploadBtn: document.getElementById('ed-poster-upload-btn'),
    edPosterStatus: document.getElementById('ed-poster-status'),
    edImagePath: document.getElementById('ed-image-path'),
    edName: document.getElementById('ed-name'),
    edStatus: document.getElementById('ed-status'),
    edBadge: document.getElementById('ed-badge'),
    edCats: document.getElementById('ed-categories'),
    edPriceRows: document.getElementById('ed-price-rows'),
    edAddPriceBtn: document.getElementById('ed-add-price-btn'),
    edKeywords: document.getElementById('ed-keywords'),

    // Delete Modal
    deleteModal: document.getElementById('delete-modal'),
    deleteClose: document.getElementById('delete-close'),
    deleteCancel: document.getElementById('delete-cancel'),
    deleteHideBtn: document.getElementById('delete-hide-btn'),
    deleteConfirmBtn: document.getElementById('delete-confirm-btn'),
    deleteImg: document.getElementById('delete-preview-img'),
    deleteName: document.getElementById('delete-preview-name'),

    // Toast
    toast: document.getElementById('admin-toast'),
    toastIcon: document.querySelector('#admin-toast .toast__icon'),
    toastTitle: document.getElementById('admin-toast-title'),
    toastDesc: document.getElementById('admin-toast-desc'),
    toastClose: document.getElementById('admin-toast-close')
  };

  // Temporary upload staged inside the open editor modal before clicking Save to Draft
  let editorStagedUpload = null;
  let toastTimer = null;

  // ── UTF-8 Safe Base64 Helpers (preserves Kurdish & Arabic text) ──
  function utf8ToBase64(str) {
    const bytes = new TextEncoder().encode(str);
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary);
  }

  function base64ToUtf8(b64) {
    const cleaned = b64.replace(/\s/g, '');
    const binary = atob(cleaned);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder('utf-8').decode(bytes);
  }

  function slugify(str) {
    return (str || 'product')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || `product-${Date.now()}`;
  }

  function stripQuery(path) {
    return (path || '').split('?')[0].replace(/^\/+/, '');
  }

  function formatDate(iso) {
    if (!iso) return 'Not yet published';
    try {
      const d = new Date(iso);
      return d.toLocaleString(undefined, {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
      });
    } catch (e) {
      return iso;
    }
  }

  // ── Toast Notification ──
  function showToast(type, title, desc) {
    if (!el.toast) return;
    clearTimeout(toastTimer);
    const isErr = type === 'error';
    el.toast.classList.remove('toast--success', 'toast--error', 'toast--visible');
    el.toast.classList.add(isErr ? 'toast--error' : 'toast--success');
    if (el.toastIcon) {
      el.toastIcon.innerHTML = isErr
        ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>'
        : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>';
    }
    el.toastTitle.textContent = title;
    el.toastDesc.textContent = desc || '';
    requestAnimationFrame(() => {
      el.toast.classList.add('toast--visible');
    });
    toastTimer = setTimeout(() => {
      el.toast.classList.remove('toast--visible');
    }, 5200);
  }

  // ── Token Persistence ──
  function getStoredToken() {
    try {
      return sessionStorage.getItem(TOKEN_KEY) || localStorage.getItem(TOKEN_KEY) || '';
    } catch (e) {
      return '';
    }
  }

  function saveStoredToken(token, remember) {
    try {
      sessionStorage.removeItem(TOKEN_KEY);
      localStorage.removeItem(TOKEN_KEY);
      if (remember) {
        localStorage.setItem(TOKEN_KEY, token);
      } else {
        sessionStorage.setItem(TOKEN_KEY, token);
      }
    } catch (e) {}
  }

  function clearStoredToken() {
    try {
      sessionStorage.removeItem(TOKEN_KEY);
      localStorage.removeItem(TOKEN_KEY);
    } catch (e) {}
  }

  // ── GitHub API Helpers ──
  function ghHeaders(token) {
    return {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'Content-Type': 'application/json'
    };
  }

  async function ghRequest(path, options = {}) {
    const token = options.token || state.token;
    const url = path.startsWith('http') ? path : `${API_BASE}${path}`;
    const res = await fetch(url, {
      ...options,
      cache: 'no-store',
      headers: {
        ...ghHeaders(token),
        ...(options.headers || {})
      }
    });

    let data = null;
    try {
      data = await res.json();
    } catch (e) {}

    if (!res.ok) {
      const err = new Error((data && data.message) || `GitHub API error (HTTP ${res.status})`);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  async function verifyAndLoadFromGitHub(token) {
    // 1. Verify repository access and push permission
    const repo = await ghRequest('', { token });
    if (repo.permissions && repo.permissions.push === false) {
      throw new Error('This token has read-only access. Set Repository permission "Contents" to "Read and write".');
    }

    // 2. Optionally fetch GitHub username (Fine-Grained PATs scoped only to repo may not allow /user)
    let username = REPO_OWNER;
    try {
      const user = await ghRequest('https://api.github.com/user', { token });
      if (user && user.login) username = user.login;
    } catch (e) {
      // Gracefully fall back to repo owner
    }

    // 3. Load products.json from GitHub Contents API
    let catalog = null;
    let fileSha = null;
    let needsInitialUpload = false;

    try {
      const contentRes = await ghRequest(`/contents/${DATA_PATH}?ref=${REPO_BRANCH}&t=${Date.now()}`, { token });
      fileSha = contentRes.sha;
      const decoded = base64ToUtf8(contentRes.content || '');
      catalog = JSON.parse(decoded);
    } catch (err) {
      if (err.status === 404) {
        // Not pushed to GitHub yet — seed from local products.json if available
        needsInitialUpload = true;
        const localRes = await fetch(`./${DATA_PATH}?t=${Date.now()}`, { cache: 'no-store' });
        if (localRes.ok) {
          catalog = await localRes.json();
        } else {
          catalog = { version: 1, updatedAt: '', categories: DEFAULT_CATEGORIES, products: [] };
        }
      } else {
        throw err;
      }
    }

    normalizeCatalog(catalog);
    return { username, catalog, fileSha, needsInitialUpload };
  }

  function normalizeCatalog(catalog) {
    if (!Array.isArray(catalog.categories) || catalog.categories.length === 0) {
      catalog.categories = DEFAULT_CATEGORIES.map(c => ({ ...c }));
    }
    if (!Array.isArray(catalog.products)) {
      catalog.products = [];
    }
    catalog.products = catalog.products.map(p => ({
      id: p.id || slugify(p.name),
      name: p.name || 'Untitled Product',
      image: p.image || '',
      categories: Array.isArray(p.categories) ? p.categories : [],
      keywords: p.keywords || '',
      status: ['active', 'out_of_stock', 'hidden'].includes(p.status) ? p.status : 'active',
      badge: p.badge || '',
      prices: Array.isArray(p.prices)
        ? p.prices.filter(x => x && (x.label || x.amount)).map(x => ({
            label: String(x.label || ''),
            amount: String(x.amount || '')
          }))
        : []
    }));
  }

  // ── Image Optimization to WebP in Browser (skips re-encoding already-optimized WebPs) ──
  function optimizeImageFile(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Could not read the selected image file.'));
      reader.onload = () => {
        const origDataUrl = reader.result;
        const img = new Image();
        img.onerror = () => reject(new Error('Selected file is not a valid image.'));
        img.onload = () => {
          const maxDim = 900;
          let width = img.naturalWidth || 700;
          let height = img.naturalHeight || 700;

          // Keep already-optimized WebP files untouched (zero generational quality loss)
          if (file.type === 'image/webp' && width <= maxDim && height <= maxDim && file.size <= 160 * 1024) {
            const base64 = origDataUrl.split(',')[1];
            const sizeKb = Math.max(1, Math.round(file.size / 1024));
            resolve({ dataUrl: origDataUrl, base64, ext: 'webp', sizeKb, width, height });
            return;
          }

          if (width > maxDim || height > maxDim) {
            if (width >= height) {
              height = Math.round((height / width) * maxDim);
              width = maxDim;
            } else {
              width = Math.round((width / height) * maxDim);
              height = maxDim;
            }
          }

          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, width, height);

          let dataUrl = canvas.toDataURL('image/webp', 0.88);
          let ext = 'webp';
          if (!dataUrl.startsWith('data:image/webp')) {
            dataUrl = canvas.toDataURL('image/jpeg', 0.88);
            ext = 'jpg';
          }

          const base64 = dataUrl.split(',')[1];
          const sizeKb = Math.max(1, Math.round((base64.length * 3) / 4 / 1024));
          resolve({ dataUrl, base64, ext, sizeKb, width, height });
        };
        img.src = origDataUrl;
      };
      reader.readAsDataURL(file);
    });
  }

  // ── Dirty Tracking & UI Sync ──
  function computeDirty() {
    if (!state.catalog) return false;
    const current = JSON.stringify(state.catalog.products);
    const hasPendingFiles = Object.keys(state.pendingUploads).length > 0;
    return current !== state.originalSnapshot || hasPendingFiles;
  }

  function updateDirtyBar() {
    state.isDirty = computeDirty();
    el.dirtyBar.classList.toggle('is-visible', state.isDirty);

    if (!state.isDirty) return;

    const uploadCount = Object.keys(state.pendingUploads).length;
    if (state.mode === 'local') {
      el.dirtyText.textContent = uploadCount > 0
        ? `Unsaved preview edits (+ ${uploadCount} poster staged). Sign in with GitHub to publish live.`
        : 'Unsaved preview edits. Download products.json or sign in with GitHub to publish live.';
      el.publishBtn.style.display = 'none';
      el.downloadJsonBtn.style.display = 'inline-flex';
    } else {
      el.dirtyText.textContent = uploadCount > 0
        ? `Unsaved changes ready to publish (+ ${uploadCount} poster image${uploadCount > 1 ? 's' : ''}).`
        : 'You have unsaved changes ready to publish to your live store.';
      el.publishBtn.style.display = 'inline-flex';
      el.downloadJsonBtn.style.display = 'none';
    }
  }

  function getImagePreviewSrc(imagePath) {
    const clean = stripQuery(imagePath);
    if (state.pendingUploads[clean]) {
      return state.pendingUploads[clean].previewUrl;
    }
    return imagePath || 'img/GsLogo.svg';
  }

  function getCategoryLabel(catId) {
    const cats = (state.catalog && state.catalog.categories) || DEFAULT_CATEGORIES;
    const found = cats.find(c => c.id === catId);
    return found ? found.label : catId;
  }

  function updateStats() {
    const products = (state.catalog && state.catalog.products) || [];
    const total = products.length;
    const active = products.filter(p => p.status === 'active').length;
    const oos = products.filter(p => p.status === 'out_of_stock').length;
    const hidden = products.filter(p => p.status === 'hidden').length;

    el.statTotal.textContent = total;
    el.statActive.textContent = active;
    el.statOos.textContent = oos;
    el.statHidden.textContent = hidden;
  }

  function renderProductList() {
    if (!state.catalog) return;
    updateStats();
    updateDirtyBar();

    const products = state.catalog.products;
    const query = state.searchQuery.trim().toLowerCase();
    const isFiltered = Boolean(query) || state.statusFilter !== 'all';

    const filtered = products.filter(p => {
      const matchesStatus = state.statusFilter === 'all' || p.status === state.statusFilter;
      if (!matchesStatus) return false;
      if (!query) return true;
      const priceText = (p.prices || []).map(x => `${x.label} ${x.amount}`).join(' ');
      const blob = `${p.name} ${p.keywords} ${p.badge} ${priceText}`.toLowerCase();
      return blob.includes(query);
    });

    el.productList.innerHTML = '';

    if (filtered.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'admin-empty';
      empty.innerHTML = '<h3>No products match this view</h3><p>Try clearing your search or status filter, or add a new product.</p>';
      el.productList.appendChild(empty);
      return;
    }

    const frag = document.createDocumentFragment();

    filtered.forEach(product => {
      const realIndex = products.findIndex(x => x.id === product.id);
      const cleanImgPath = stripQuery(product.image);
      const hasPendingImg = Boolean(state.pendingUploads[cleanImgPath]);

      const row = document.createElement('div');
      row.className = 'admin-item' + (product.status === 'hidden' ? ' admin-item--hidden' : '');

      // Thumbnail
      const thumbWrap = document.createElement('div');
      thumbWrap.className = 'admin-item__thumb-wrap';

      const img = document.createElement('img');
      img.className = 'admin-item__thumb';
      img.src = getImagePreviewSrc(product.image);
      img.alt = product.name;
      img.loading = 'lazy';
      thumbWrap.appendChild(img);

      if (hasPendingImg) {
        const dot = document.createElement('span');
        dot.className = 'admin-item__pending-dot';
        dot.textContent = 'New';
        thumbWrap.appendChild(dot);
      }

      // Info column
      const info = document.createElement('div');
      info.className = 'admin-item__info';

      const titleRow = document.createElement('div');
      titleRow.className = 'admin-item__title-row';

      const nameEl = document.createElement('span');
      nameEl.className = 'admin-item__name';
      nameEl.textContent = product.name;
      titleRow.appendChild(nameEl);

      const statusBadge = document.createElement('span');
      statusBadge.className = `status-badge status-badge--${product.status}`;
      statusBadge.textContent = product.status === 'active'
        ? 'Active'
        : product.status === 'out_of_stock'
          ? 'Out of Stock'
          : 'Hidden';
      titleRow.appendChild(statusBadge);

      if (product.badge) {
        const hl = document.createElement('span');
        hl.className = 'status-badge status-badge--highlight';
        hl.textContent = product.badge;
        titleRow.appendChild(hl);
      }

      info.appendChild(titleRow);

      // Prices row
      const pricesWrap = document.createElement('div');
      pricesWrap.className = 'admin-item__prices';
      if (product.prices && product.prices.length > 0) {
        product.prices.forEach(pr => {
          const chip = document.createElement('span');
          chip.className = 'admin-price-chip';
          if (pr.label) {
            const lbl = document.createElement('span');
            lbl.textContent = pr.label;
            chip.appendChild(lbl);
          }
          if (pr.amount) {
            const amt = document.createElement('strong');
            amt.textContent = pr.amount;
            chip.appendChild(amt);
          }
          pricesWrap.appendChild(chip);
        });
      } else {
        const chip = document.createElement('span');
        chip.className = 'admin-price-chip admin-price-chip--muted';
        chip.textContent = 'Price on poster (click Edit to add text prices)';
        pricesWrap.appendChild(chip);
      }
      info.appendChild(pricesWrap);

      // Categories row
      if (product.categories && product.categories.length > 0) {
        const catsWrap = document.createElement('div');
        catsWrap.className = 'admin-item__cats';
        product.categories.forEach(cid => {
          const tag = document.createElement('span');
          tag.className = 'admin-cat-tag';
          tag.textContent = getCategoryLabel(cid);
          catsWrap.appendChild(tag);
        });
        info.appendChild(catsWrap);
      }

      // Actions column
      const actions = document.createElement('div');
      actions.className = 'admin-item__actions';

      // Quick status select
      const statusSel = document.createElement('select');
      statusSel.className = 'admin-status-select';
      statusSel.setAttribute('aria-label', `Status for ${product.name}`);
      [
        { value: 'active', text: 'Active' },
        { value: 'out_of_stock', text: 'Out of Stock' },
        { value: 'hidden', text: 'Hidden' }
      ].forEach(opt => {
        const o = document.createElement('option');
        o.value = opt.value;
        o.textContent = opt.text;
        o.selected = product.status === opt.value;
        statusSel.appendChild(o);
      });
      statusSel.addEventListener('change', () => {
        product.status = statusSel.value;
        renderProductList();
      });
      actions.appendChild(statusSel);

      // Move Up
      const upBtn = document.createElement('button');
      upBtn.type = 'button';
      upBtn.className = 'admin-icon-btn';
      upBtn.title = isFiltered ? 'Clear search/filter to reorder' : 'Move up';
      upBtn.setAttribute('aria-label', `Move ${product.name} up`);
      upBtn.disabled = isFiltered || realIndex <= 0;
      upBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 15l-6-6-6 6"/></svg>';
      upBtn.addEventListener('click', () => moveProduct(realIndex, -1));
      actions.appendChild(upBtn);

      // Move Down
      const downBtn = document.createElement('button');
      downBtn.type = 'button';
      downBtn.className = 'admin-icon-btn';
      downBtn.title = isFiltered ? 'Clear search/filter to reorder' : 'Move down';
      downBtn.setAttribute('aria-label', `Move ${product.name} down`);
      downBtn.disabled = isFiltered || realIndex >= products.length - 1;
      downBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>';
      downBtn.addEventListener('click', () => moveProduct(realIndex, 1));
      actions.appendChild(downBtn);

      // Edit button
      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'btn btn--ghost admin-btn-sm';
      editBtn.textContent = 'Edit';
      editBtn.addEventListener('click', () => openEditor(product.id));
      actions.appendChild(editBtn);

      // Delete button
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'admin-icon-btn admin-icon-btn--danger';
      delBtn.title = 'Delete product';
      delBtn.setAttribute('aria-label', `Delete ${product.name}`);
      delBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>';
      delBtn.addEventListener('click', () => openDeleteModal(product.id));
      actions.appendChild(delBtn);

      row.appendChild(thumbWrap);
      row.appendChild(info);
      row.appendChild(actions);
      frag.appendChild(row);
    });

    el.productList.appendChild(frag);
  }

  function moveProduct(index, delta) {
    const products = state.catalog.products;
    const target = index + delta;
    if (target < 0 || target >= products.length) return;
    const [moved] = products.splice(index, 1);
    products.splice(target, 0, moved);
    renderProductList();
  }

  // ── Editor Modal ──
  function renderEditorCategories(selectedIds) {
    const cats = (state.catalog && state.catalog.categories) || DEFAULT_CATEGORIES;
    const selectedSet = new Set(selectedIds || []);
    el.edCats.innerHTML = '';

    cats.forEach(cat => {
      const lbl = document.createElement('label');
      lbl.className = 'editor-cat-pill' + (selectedSet.has(cat.id) ? ' is-checked' : '');

      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.value = cat.id;
      cb.checked = selectedSet.has(cat.id);
      cb.addEventListener('change', () => {
        lbl.classList.toggle('is-checked', cb.checked);
      });

      const txt = document.createElement('span');
      txt.textContent = cat.label;

      lbl.appendChild(cb);
      lbl.appendChild(txt);
      el.edCats.appendChild(lbl);
    });
  }

  function addPriceRow(label = '', amount = '') {
    const row = document.createElement('div');
    row.className = 'price-row';

    const labelInput = document.createElement('input');
    labelInput.type = 'text';
    labelInput.className = 'price-row__label';
    labelInput.placeholder = 'Plan (e.g. 1 Month)';
    labelInput.value = label;

    const amountInput = document.createElement('input');
    amountInput.type = 'text';
    amountInput.className = 'price-row__amount';
    amountInput.placeholder = 'Price (e.g. 20,000 IQD)';
    amountInput.value = amount;

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'admin-icon-btn admin-icon-btn--danger';
    removeBtn.setAttribute('aria-label', 'Remove price option');
    removeBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';
    removeBtn.addEventListener('click', () => row.remove());

    row.appendChild(labelInput);
    row.appendChild(amountInput);
    row.appendChild(removeBtn);
    el.edPriceRows.appendChild(row);
  }

  function openEditor(productId = null) {
    state.editingId = productId;
    editorStagedUpload = null;
    el.edPosterFile.value = '';
    el.edPosterStatus.textContent = '';

    const product = productId
      ? state.catalog.products.find(p => p.id === productId)
      : null;

    if (product) {
      el.editorTitle.textContent = 'Edit Product';
      el.edName.value = product.name;
      el.edStatus.value = product.status;
      el.edBadge.value = product.badge || '';
      el.edImagePath.value = product.image || '';
      el.edPosterPreview.src = getImagePreviewSrc(product.image);
      el.edKeywords.value = product.keywords || '';
      renderEditorCategories(product.categories);

      el.edPriceRows.innerHTML = '';
      if (product.prices && product.prices.length > 0) {
        product.prices.forEach(pr => addPriceRow(pr.label, pr.amount));
      }
    } else {
      el.editorTitle.textContent = 'Add New Product';
      el.edName.value = '';
      el.edStatus.value = 'active';
      el.edBadge.value = '';
      el.edImagePath.value = '';
      el.edPosterPreview.src = 'img/GsLogo.svg';
      el.edKeywords.value = '';
      renderEditorCategories(['productivity']);
      el.edPriceRows.innerHTML = '';
      addPriceRow('1 Month', '');
    }

    el.editorModal.classList.add('is-open');
    document.body.style.overflow = 'hidden';
    setTimeout(() => el.edName.focus(), 60);
  }

  function closeEditor() {
    el.editorModal.classList.remove('is-open');
    document.body.style.overflow = '';
    editorStagedUpload = null;
  }

  async function handlePosterFileSelect(file) {
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      showToast('error', 'Invalid file', 'Please select an image file (WebP, PNG, or JPG).');
      return;
    }

    el.edPosterStatus.textContent = 'Optimizing image...';
    try {
      const optimized = await optimizeImageFile(file);

      // Determine clean target repo path
      const existingClean = stripQuery(el.edImagePath.value.trim());
      let targetPath = '';
      if (existingClean && existingClean.startsWith('poster/') && existingClean.endsWith(`.${optimized.ext}`)) {
        targetPath = existingClean;
      } else {
        const baseName = slugify(el.edName.value.trim() || file.name.replace(/\.[^.]+$/, ''));
        targetPath = `poster/${baseName}.${optimized.ext}`;
      }

      const versionedPath = `${targetPath}?v=${Math.floor(Date.now() / 1000)}`;
      editorStagedUpload = {
        cleanPath: targetPath,
        versionedPath,
        base64: optimized.base64,
        previewUrl: optimized.dataUrl,
        sizeKb: optimized.sizeKb
      };

      el.edPosterPreview.src = optimized.dataUrl;
      el.edImagePath.value = versionedPath;
      el.edPosterStatus.textContent = `Ready to upload: ${targetPath} (${optimized.sizeKb} KB, ${optimized.width}×${optimized.height})`;
    } catch (err) {
      el.edPosterStatus.textContent = '';
      showToast('error', 'Image error', err.message);
    }
  }

  function handleEditorSubmit(e) {
    e.preventDefault();
    const name = el.edName.value.trim();
    if (!name) {
      el.edName.focus();
      showToast('error', 'Product name required', 'Please enter a name for this product.');
      return;
    }

    const categories = Array.from(el.edCats.querySelectorAll('input[type="checkbox"]:checked'))
      .map(cb => cb.value);

    const prices = [];
    el.edPriceRows.querySelectorAll('.price-row').forEach(row => {
      const label = row.querySelector('.price-row__label').value.trim();
      const amount = row.querySelector('.price-row__amount').value.trim();
      if (label || amount) {
        prices.push({ label, amount });
      }
    });

    let imagePath = el.edImagePath.value.trim();
    if (editorStagedUpload) {
      const cleanPath = stripQuery(imagePath) || editorStagedUpload.cleanPath;
      state.pendingUploads[cleanPath] = {
        base64: editorStagedUpload.base64,
        previewUrl: editorStagedUpload.previewUrl,
        sizeKb: editorStagedUpload.sizeKb
      };
      if (!imagePath) {
        imagePath = editorStagedUpload.versionedPath;
      }
    }

    const keywords = el.edKeywords.value.trim() || name;
    const status = el.edStatus.value;
    const badge = el.edBadge.value.trim();

    if (state.editingId) {
      const existing = state.catalog.products.find(p => p.id === state.editingId);
      if (existing) {
        existing.name = name;
        existing.image = imagePath;
        existing.categories = categories;
        existing.keywords = keywords;
        existing.status = status;
        existing.badge = badge;
        existing.prices = prices;
      }
    } else {
      let newId = slugify(name);
      if (state.catalog.products.some(p => p.id === newId)) {
        newId = `${newId}-${Date.now().toString().slice(-4)}`;
      }
      state.catalog.products.unshift({
        id: newId,
        name,
        image: imagePath,
        categories,
        keywords,
        status,
        badge,
        prices
      });
    }

    closeEditor();
    renderProductList();
    showToast('success', 'Draft updated', 'Click "Save & Publish" to push changes to your live store.');
  }

  // ── Delete Modal ──
  function openDeleteModal(productId) {
    const product = state.catalog.products.find(p => p.id === productId);
    if (!product) return;
    state.deletingId = productId;
    el.deleteImg.src = getImagePreviewSrc(product.image);
    el.deleteName.textContent = product.name;
    el.deleteModal.classList.add('is-open');
    document.body.style.overflow = 'hidden';
  }

  function closeDeleteModal() {
    el.deleteModal.classList.remove('is-open');
    document.body.style.overflow = '';
    state.deletingId = null;
  }

  // ── Publish to GitHub ──
  async function uploadFileToGitHub(repoPath, base64Content, commitMessage) {
    // Check if file already exists to get its SHA
    let existingSha = null;
    try {
      const info = await ghRequest(`/contents/${repoPath}?ref=${REPO_BRANCH}&t=${Date.now()}`);
      existingSha = info.sha;
    } catch (err) {
      if (err.status !== 404) throw err;
    }

    const body = {
      message: commitMessage,
      content: base64Content,
      branch: REPO_BRANCH
    };
    if (existingSha) body.sha = existingSha;

    return await ghRequest(`/contents/${repoPath}`, {
      method: 'PUT',
      body: JSON.stringify(body)
    });
  }

  async function publishToGitHub() {
    if (state.mode !== 'github' || state.isPublishing) return;
    state.isPublishing = true;
    const origBtnHtml = el.publishBtn.innerHTML;
    el.publishBtn.disabled = true;
    el.discardBtn.disabled = true;

    try {
      // 1. Upload any staged poster images still referenced by products
      const referencedPaths = new Set(
        state.catalog.products.map(p => stripQuery(p.image)).filter(Boolean)
      );
      const uploadsToCommit = Object.entries(state.pendingUploads)
        .filter(([path]) => referencedPaths.has(path));

      for (let i = 0; i < uploadsToCommit.length; i++) {
        const [repoPath, fileData] = uploadsToCommit[i];
        el.publishBtn.textContent = `Uploading poster ${i + 1}/${uploadsToCommit.length}...`;
        await uploadFileToGitHub(
          repoPath,
          fileData.base64,
          `Store Admin: update poster ${repoPath}`
        );
      }

      // 2. Refresh latest SHA of products.json right before committing (prevents 409 conflicts)
      el.publishBtn.textContent = 'Publishing catalog...';
      try {
        const latest = await ghRequest(`/contents/${DATA_PATH}?ref=${REPO_BRANCH}&t=${Date.now()}`);
        state.fileSha = latest.sha;
      } catch (err) {
        if (err.status === 404) {
          state.fileSha = null;
        } else {
          throw err;
        }
      }

      // 3. Commit updated products.json
      state.catalog.updatedAt = new Date().toISOString();
      const jsonText = JSON.stringify(state.catalog, null, 2) + '\n';
      const payload = {
        message: `Store Admin: update store (${state.catalog.products.length} products)`,
        content: utf8ToBase64(jsonText),
        branch: REPO_BRANCH
      };
      if (state.fileSha) {
        payload.sha = state.fileSha;
      }

      const result = await ghRequest(`/contents/${DATA_PATH}`, {
        method: 'PUT',
        body: JSON.stringify(payload)
      });

      state.fileSha = result.content ? result.content.sha : state.fileSha;
      state.pendingUploads = {};
      state.originalSnapshot = JSON.stringify(state.catalog.products);
      el.metaText.textContent = `Last published: ${formatDate(state.catalog.updatedAt)}`;

      // Show publish success banner
      if (result.commit && result.commit.html_url) {
        el.publishCommitLink.href = result.commit.html_url;
        el.publishCommitLink.style.display = 'inline';
      } else {
        el.publishCommitLink.style.display = 'none';
      }
      el.publishBannerText.textContent = 'Published to GitHub! Your live store updates automatically in ~30–60 seconds.';
      el.publishBanner.classList.add('is-visible');

      renderProductList();
      showToast('success', 'Published to GitHub', 'GitHub Pages will refresh your live store in ~30–60 seconds.');
    } catch (err) {
      let msg = err.message || 'Could not publish changes.';
      if (err.status === 401) {
        msg = 'Your GitHub token expired or is invalid. Please sign out and sign in again.';
      } else if (err.status === 403) {
        msg = 'Permission denied. Make sure your GitHub token has "Contents: Read and write" permission.';
      }
      showToast('error', 'Publish failed', msg);
    } finally {
      state.isPublishing = false;
      el.publishBtn.innerHTML = origBtnHtml;
      el.publishBtn.disabled = false;
      el.discardBtn.disabled = false;
    }
  }

  function downloadCatalogJson() {
    if (!state.catalog) return;
    state.catalog.updatedAt = new Date().toISOString();
    const jsonText = JSON.stringify(state.catalog, null, 2) + '\n';
    const blob = new Blob([jsonText], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'products.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast('success', 'Downloaded products.json', 'Replace products.json in your repo or sign in with GitHub for 1-click publishing.');
  }

  // ── Enter / Exit Dashboard ──
  function enterDashboard(mode, catalog, meta = {}) {
    state.mode = mode;
    state.catalog = catalog;
    state.fileSha = meta.fileSha || null;
    state.pendingUploads = {};
    state.originalSnapshot = meta.needsInitialUpload
      ? '__FORCE_DIRTY__'
      : JSON.stringify(catalog.products);

    el.authSection.style.display = 'none';
    el.dashboard.classList.add('is-visible');
    el.publishBanner.classList.remove('is-visible');

    if (mode === 'github') {
      el.connPill.classList.remove('admin-conn-pill--local');
      el.connText.textContent = `Connected as ${state.username} • ${REPO_BRANCH}`;
      el.reloadBtn.style.display = 'inline-flex';
      el.signOutBtn.textContent = 'Sign Out';
    } else {
      el.connPill.classList.add('admin-conn-pill--local');
      el.connText.textContent = 'Local Preview Mode (Not Connected to GitHub)';
      el.reloadBtn.style.display = 'none';
      el.signOutBtn.textContent = 'Sign In with GitHub';
    }

    el.metaText.textContent = meta.needsInitialUpload
      ? 'products.json is not on GitHub yet — click Save & Publish to upload it.'
      : `Last updated: ${formatDate(catalog.updatedAt)}`;

    renderProductList();
  }

  function showAuthScreen(errorMsg = '') {
    el.dashboard.classList.remove('is-visible');
    el.authSection.style.display = 'block';
    if (errorMsg) {
      el.authError.textContent = errorMsg;
      el.authError.classList.add('is-visible');
    } else {
      el.authError.classList.remove('is-visible');
    }
  }

  async function signInWithToken(token, remember, silent = false) {
    el.authError.classList.remove('is-visible');
    const origText = el.authSubmit.textContent;
    el.authSubmit.disabled = true;
    el.authSubmit.textContent = 'Connecting to GitHub...';

    try {
      const result = await verifyAndLoadFromGitHub(token);
      state.token = token;
      state.username = result.username;
      saveStoredToken(token, remember);
      enterDashboard('github', result.catalog, {
        fileSha: result.fileSha,
        needsInitialUpload: result.needsInitialUpload
      });
      if (!silent) {
        showToast('success', 'Signed in', `Connected to ${REPO_OWNER}/${REPO_NAME}`);
      }
    } catch (err) {
      if (silent) {
        clearStoredToken();
        showAuthScreen('');
      } else {
        let friendly = err.message || 'Could not connect to GitHub.';
        if (err.status === 401) {
          friendly = 'Invalid or expired GitHub token. Please check the token and try again.';
        } else if (err.status === 404) {
          friendly = `Token does not have access to ${REPO_OWNER}/${REPO_NAME}. Make sure you selected this repository.`;
        }
        showAuthScreen(friendly);
      }
    } finally {
      el.authSubmit.disabled = false;
      el.authSubmit.textContent = origText;
    }
  }

  async function enterLocalPreview() {
    el.authError.classList.remove('is-visible');
    try {
      const res = await fetch(`./${DATA_PATH}?t=${Date.now()}`, { cache: 'no-store' });
      if (!res.ok) throw new Error(`Could not load ./${DATA_PATH} (HTTP ${res.status}).`);
      const catalog = await res.json();
      normalizeCatalog(catalog);
      enterDashboard('local', catalog);
      showToast('success', 'Local Preview Ready', 'Test editing products here, or sign in with your GitHub token to publish live.');
    } catch (err) {
      showAuthScreen('Local preview requires serving the site over http:// or opening the live URL. Sign in with your GitHub token instead.');
    }
  }

  // ── Event Wiring ──
  el.tokenToggle.addEventListener('click', () => {
    const isPassword = el.tokenInput.type === 'password';
    el.tokenInput.type = isPassword ? 'text' : 'password';
    el.tokenToggle.setAttribute('aria-label', isPassword ? 'Hide token' : 'Show token');
  });

  el.authForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const token = el.tokenInput.value.trim();
    if (!token) {
      showAuthScreen('Please paste your GitHub Personal Access Token.');
      return;
    }
    signInWithToken(token, el.rememberCheck.checked, false);
  });

  el.localPreviewBtn.addEventListener('click', enterLocalPreview);

  el.addProductBtn.addEventListener('click', () => openEditor(null));

  el.reloadBtn.addEventListener('click', async () => {
    if (state.isDirty && !window.confirm('Discard unsaved edits and reload the latest store from GitHub?')) {
      return;
    }
    await signInWithToken(state.token, Boolean(localStorage.getItem(TOKEN_KEY)), false);
  });

  el.signOutBtn.addEventListener('click', () => {
    if (state.isDirty && !window.confirm('You have unsaved changes. Leave without publishing?')) {
      return;
    }
    clearStoredToken();
    state.token = '';
    state.mode = null;
    state.catalog = null;
    state.pendingUploads = {};
    state.isDirty = false;
    el.tokenInput.value = '';
    showAuthScreen('');
  });

  el.discardBtn.addEventListener('click', async () => {
    if (!window.confirm('Discard all unsaved changes?')) return;
    if (state.mode === 'github') {
      await signInWithToken(state.token, Boolean(localStorage.getItem(TOKEN_KEY)), true);
      showToast('success', 'Changes discarded', 'Reloaded the current live store from GitHub.');
    } else {
      await enterLocalPreview();
    }
  });

  el.publishBtn.addEventListener('click', publishToGitHub);
  el.downloadJsonBtn.addEventListener('click', downloadCatalogJson);

  el.publishBannerClose.addEventListener('click', () => {
    el.publishBanner.classList.remove('is-visible');
  });

  // Search & Status Filters
  el.searchInput.addEventListener('input', (e) => {
    state.searchQuery = e.target.value;
    el.searchClear.style.display = state.searchQuery ? 'block' : 'none';
    renderProductList();
  });

  el.searchClear.addEventListener('click', () => {
    el.searchInput.value = '';
    state.searchQuery = '';
    el.searchClear.style.display = 'none';
    el.searchInput.focus();
    renderProductList();
  });

  el.statusFilterBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      el.statusFilterBtns.forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      state.statusFilter = btn.dataset.status;
      renderProductList();
    });
  });

  // Editor modal events
  el.editorClose.addEventListener('click', closeEditor);
  el.editorCancel.addEventListener('click', closeEditor);
  el.editorModal.addEventListener('click', (e) => {
    if (e.target === el.editorModal) closeEditor();
  });
  el.editorForm.addEventListener('submit', handleEditorSubmit);
  el.edAddPriceBtn.addEventListener('click', () => addPriceRow('', ''));

  el.edPosterUploadBtn.addEventListener('click', () => el.edPosterFile.click());
  el.edPosterFile.addEventListener('change', (e) => {
    if (e.target.files && e.target.files[0]) {
      handlePosterFileSelect(e.target.files[0]);
    }
  });

  el.edPosterDrop.addEventListener('dragover', (e) => {
    e.preventDefault();
    el.edPosterDrop.classList.add('is-dragover');
  });
  el.edPosterDrop.addEventListener('dragleave', () => {
    el.edPosterDrop.classList.remove('is-dragover');
  });
  el.edPosterDrop.addEventListener('drop', (e) => {
    e.preventDefault();
    el.edPosterDrop.classList.remove('is-dragover');
    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      handlePosterFileSelect(e.dataTransfer.files[0]);
    }
  });

  el.edImagePath.addEventListener('change', () => {
    const val = el.edImagePath.value.trim();
    if (val && !editorStagedUpload) {
      el.edPosterPreview.src = getImagePreviewSrc(val);
    }
  });

  // Delete modal events
  el.deleteClose.addEventListener('click', closeDeleteModal);
  el.deleteCancel.addEventListener('click', closeDeleteModal);
  el.deleteModal.addEventListener('click', (e) => {
    if (e.target === el.deleteModal) closeDeleteModal();
  });

  el.deleteHideBtn.addEventListener('click', () => {
    const product = state.catalog.products.find(p => p.id === state.deletingId);
    if (product) {
      product.status = 'hidden';
      renderProductList();
      showToast('success', 'Product hidden', 'Click "Save & Publish" to hide it from the live store.');
    }
    closeDeleteModal();
  });

  el.deleteConfirmBtn.addEventListener('click', () => {
    state.catalog.products = state.catalog.products.filter(p => p.id !== state.deletingId);
    renderProductList();
    closeDeleteModal();
    showToast('success', 'Product removed', 'Click "Save & Publish" to update the live store.');
  });

  el.toastClose.addEventListener('click', () => {
    el.toast.classList.remove('toast--visible');
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (el.editorModal.classList.contains('is-open')) closeEditor();
      if (el.deleteModal.classList.contains('is-open')) closeDeleteModal();
    }
  });

  window.addEventListener('beforeunload', (e) => {
    if (state.isDirty) {
      e.preventDefault();
      e.returnValue = '';
    }
  });

  // ── Bootstrap: Auto sign-in if token already saved ──
  const savedToken = getStoredToken();
  if (savedToken) {
    el.tokenInput.value = savedToken;
    signInWithToken(savedToken, Boolean(localStorage.getItem(TOKEN_KEY)), true);
  }
})();
