// ── i18n minimal ──────────────────────────────────────────────────────────────
// Limbile stau in /public/lang/<cod>.json. Elementele traductibile din HTML au
// data-i18n="cheie" (pt textContent) sau data-i18n-ph="cheie" (pt placeholder).
// Limba implicita vine de la server (config.json ui.lang) via fullState, dar
// userul o poate suprascrie local (localStorage 'ui_lang').
// Din JS: t('cheie') returneaza traducerea (fallback pe engleza, apoi pe cheie).

const I18N = {
  dict: {},        // dictionarul limbii curente
  en: {},          // engleza (fallback mereu incarcat)
  lang: 'en',
  available: [],   // [{code, name}] descoperite

  async loadLang(code) {
    try {
      const res = await fetch(`/lang/${code}.json`, { cache: 'no-store' })
      if (!res.ok) throw new Error('not found')
      return await res.json()
    } catch { return null }
  },

  async init(serverLang) {
    // fallback engleza mereu
    this.en = (await this.loadLang('en')) || {}
    // limba efectiva: localStorage > server > 'en'
    const chosen = localStorage.getItem('ui_lang') || serverLang || 'en'
    await this.set(chosen, false)
  },

  async set(code, persist = true) {
    let d = code === 'en' ? this.en : await this.loadLang(code)
    if (!d) { code = 'en'; d = this.en }
    this.dict = d
    this.lang = code
    if (persist) localStorage.setItem('ui_lang', code)
    this.apply()
    document.dispatchEvent(new Event('i18n:applied'))
    // re-randeaza componentele dinamice (liste servicii etc.) daca exista
    if (typeof renderServicesScanList === 'function' && window._lastScanResults) {
      try { renderServicesScanList(window._lastScanResults) } catch {}
    }
  },

  t(key) {
    return (this.dict && this.dict[key]) || this.en[key] || key
  },

  // aplica traducerile pe tot DOM-ul marcat cu data-i18n / data-i18n-ph
  apply() {
    document.querySelectorAll('[data-i18n]').forEach(el => {
      const k = el.getAttribute('data-i18n')
      const v = this.t(k)
      if (v) el.textContent = v
    })
    document.querySelectorAll('[data-i18n-ph]').forEach(el => {
      const k = el.getAttribute('data-i18n-ph')
      const v = this.t(k)
      if (v) el.setAttribute('placeholder', v)
    })
    document.documentElement.setAttribute('lang', this.lang)
  }
}

// scurtatura globala
function t(key) { return I18N.t(key) }
