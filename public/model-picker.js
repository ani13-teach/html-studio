'use strict';
class ModelPicker {
  static cache = new Map();
  constructor(inputId, listId, buttonId, request) {
    this.input = document.getElementById(inputId);
    this.root = this.input.closest('.model-picker');
    this.button = document.getElementById(buttonId);
    this.toggle = this.root.querySelector('.model-toggle');
    this.request = request;
    this.revision = 0;
    this.models = [];
    this.active = -1;
    this.panel = document.createElement('div');
    this.panel.className = 'model-panel';
    this.panel.setAttribute('popover', 'manual');
    this.panel.innerHTML = `<input class="model-search" type="search" placeholder="搜索模型" autocomplete="off" aria-label="搜索模型" role="combobox" aria-autocomplete="list" aria-expanded="true" aria-controls="${listId}"><div class="model-panel-heading"><div class="model-list-status" role="status"></div><button class="text-button model-panel-refresh" type="button">刷新</button></div><div id="${listId}" class="model-options" role="listbox" aria-label="可选模型"></div>`;
    this.root.append(this.panel);
    this.search = this.panel.querySelector('input');
    this.message = this.panel.querySelector('[role=status]');
    this.refresh = this.panel.querySelector('.model-panel-refresh');
    this.refresh.addEventListener('click', () => void this.load());
    this.list = document.getElementById(listId);
    for (const control of [this.input, this.toggle]) {
      control.setAttribute('aria-controls', listId);
      control.setAttribute('aria-expanded', 'false');
      control.setAttribute('aria-haspopup', 'listbox');
    }
    this.input.addEventListener('click', () => this.open());
    this.toggle.addEventListener('click', () => this.isOpen ? this.close() : this.open(true));
    this.button.addEventListener('click', () => { this.open(true, false); void this.load(); });
    this.input.addEventListener('input', () => { if (!this.isOpen) this.open(); this.render(); });
    this.input.addEventListener('keydown', e => {
      if (e.key === 'ArrowDown') { e.preventDefault(); this.open(true); }
      if (e.key === 'Escape' && this.isOpen) { e.preventDefault(); e.stopPropagation(); this.close(); }
    });
    this.search.addEventListener('input', () => { this.active = -1; this.render(); });
    this.search.addEventListener('keydown', e => {
      if (['ArrowDown', 'ArrowUp', 'Enter'].includes(e.key)) {
        e.preventDefault();
        if (!this.filtered.length) return;
        if (e.key === 'Enter') { if (this.active >= 0) this.choose(this.filtered[this.active]); return; }
        this.active = e.key === 'ArrowDown' ? (this.active + 1) % this.filtered.length : (this.active < 0 ? this.filtered.length - 1 : (this.active - 1 + this.filtered.length) % this.filtered.length);
        this.render();
        this.list.children[this.active]?.scrollIntoView({ block: 'nearest' });
      }
    });
    this.panel.addEventListener('keydown', e => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); this.close(); this.input.focus(); }
    });
    this.list.addEventListener('pointerdown', e => e.preventDefault());
    this.list.addEventListener('click', e => {
      const option = e.target.closest('[role=option]');
      if (option) this.choose(option.dataset.model);
    });
    document.addEventListener('pointerdown', e => { if (!this.root.contains(e.target)) this.close(); });
    document.addEventListener('focusin', e => { if (!this.root.contains(e.target)) this.close(); });
    window.addEventListener('resize', () => this.position());
    document.addEventListener('scroll', e => { if (!this.panel.contains(e.target)) this.position(); }, true);
  }
  get isOpen() { return this.panel.matches(':popover-open'); }
  setContext(payload, disabled = false) {
    const key = JSON.stringify(payload);
    if (this.key !== key) {
      this.close(); this.revision++; this.key = key; this.payload = payload;
      this.models = ModelPicker.cache.get(key) || []; this.loaded = ModelPicker.cache.has(key);
      this.loading = false; this.failure = ''; this.search.value = ''; this.active = -1;
    }
    this.disabled = disabled;
    this.input.disabled = disabled; this.toggle.disabled = disabled;
    this.button.disabled = disabled || this.loading;
    this.button.textContent = this.loading ? '正在获取…' : this.loaded ? '刷新列表' : '获取模型列表';
    if (disabled) this.close();
  }
  open(focusSearch = false, autoLoad = true) {
    if (this.disabled) return;
    if (!this.isOpen) {
      this.search.value = ''; this.active = -1;
      this.panel.showPopover();
      this.input.setAttribute('aria-expanded', 'true'); this.toggle.setAttribute('aria-expanded', 'true');
    }
    this.render(); this.position();
    if (focusSearch) this.search.focus({ preventScroll: true });
    if (autoLoad && !this.loaded && !this.loading) void this.load();
  }
  close() {
    if (this.isOpen) this.panel.hidePopover();
    this.input.setAttribute('aria-expanded', 'false'); this.toggle.setAttribute('aria-expanded', 'false');
  }
  position() {
    if (!this.isOpen) return;
    const anchor = this.root.querySelector('.model-control').getBoundingClientRect();
    if (anchor.bottom < 0 || anchor.top > innerHeight) { this.close(); return; }
    const below = innerHeight - anchor.bottom - 14, above = anchor.top - 14;
    const up = below < 230 && above > below;
    const height = Math.min(330, Math.max(100, up ? above : below));
    this.panel.style.width = Math.min(Math.max(anchor.width, 260), innerWidth - 24) + 'px';
    this.panel.style.left = Math.max(12, Math.min(anchor.left, innerWidth - this.panel.offsetWidth - 12)) + 'px';
    this.panel.style.maxHeight = height + 'px';
    this.panel.style.top = (up ? Math.max(8, anchor.top - this.panel.offsetHeight - 6) : anchor.bottom + 6) + 'px';
  }
  async load() {
    if (this.loading || this.disabled) return;
    const revision = this.revision, key = this.key;
    this.loading = true; this.failure = ''; this.button.disabled = true; this.button.textContent = '正在获取…'; this.render();
    try {
      const result = await this.request(this.payload);
      if (revision !== this.revision) return;
      this.models = [...new Set(result.models.filter(m => typeof m === 'string' && m.trim()))];
      this.loaded = true; ModelPicker.cache.set(key, this.models);
    } catch (e) {
      if (revision !== this.revision) return;
      this.failure = e.message || '获取失败，请重试。';
    } finally {
      if (revision === this.revision) {
        this.loading = false; this.button.disabled = this.disabled;
        this.button.textContent = this.failure ? '重新获取' : '刷新列表';
        this.active = -1; this.render(); this.position();
      }
    }
  }
  render() {
    const query = this.search.value.trim().toLowerCase();
    this.filtered = this.models.filter(model => model.toLowerCase().includes(query));
    this.message.textContent = this.loading ? '正在获取模型列表…' : this.failure || (!this.models.length ? '暂无模型，可手动填写模型 ID。' : !this.filtered.length ? '没有匹配的模型，可手动填写模型 ID。' : query ? this.filtered.length + ' / ' + this.models.length + ' 个模型' : this.models.length + ' 个模型');
    this.message.classList.toggle('failed', Boolean(this.failure));
    this.refresh.disabled = this.loading || this.disabled;
    this.refresh.textContent = this.failure ? '重试' : '刷新';
    this.list.setAttribute('aria-busy', String(this.loading));
    this.list.replaceChildren();
    this.filtered.forEach((model, index) => {
      const option = document.createElement('div');
      option.id = this.list.id + '-' + index;
      option.className = 'model-option'; option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', String(model === this.input.value.trim()));
      option.classList.toggle('active', index === this.active);
      option.dataset.model = model; option.textContent = model; this.list.append(option);
    });
    if (this.active >= 0 && this.filtered[this.active]) this.search.setAttribute('aria-activedescendant', this.list.id + '-' + this.active);
    else this.search.removeAttribute('aria-activedescendant');
    this.position();
  }
  choose(model) {
    this.input.value = model; this.close(); this.input.focus({ preventScroll: true });
    this.input.dispatchEvent(new Event('change', { bubbles: true }));
  }
}
