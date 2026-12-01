'use strict';

const {
  url, csrfToken, fmt, statusLabel, roleLabel, oldVal,
  formatDateTimeId, formatShortDateId,
} = require('./helpers');

function esc(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function createViewHelpers(session, requestUri) {
  function csrf() {
    return `<input type="hidden" name="csrf" value="${esc(csrfToken(session))}">`;
  }

  function postForm(action, target = null, cls = '') {
    const labels = {
      login: 'Masuk akun', logout: 'Keluar akun', save: 'Simpan data', delete: 'Hapus data',
      assess: 'Simpan penilaian', acc_borda: 'Setujui hasil konsensus Borda',
      cancel_acc_borda: 'Batalkan persetujuan Borda', review: 'Tinjau pilihan', vote: 'Kirim suara',
      open: 'Buka sesi', close: 'Tutup sesi', publish: 'Publikasikan keputusan',
      unpublish: 'Batalkan publikasi keputusan', resolve: 'Tetapkan hasil seri',
      password: 'Ganti kata sandi', add_member: 'Tambah anggota kelompok',
      remove_member: 'Keluarkan anggota kelompok',
    };
    const label = labels[action] || 'Formulir GDSS KKN';
    return `<form method="post" action="${esc(target || requestUri)}" class="${esc(cls)}" aria-label="${esc(label)}">` +
      csrf() +
      `<input type="hidden" name="action" value="${esc(action)}">`;
  }

  function fieldError(field, errors) {
    if (errors && errors[field]) {
      return `<p class="field-error" id="${esc(field)}-error">${esc(errors[field])}</p>`;
    }
    return '';
  }

  function inputField(name, label, input, errors, options = {}) {
    const type = options.type || 'text';
    const required = options.required !== undefined ? options.required : true;
    const value = type === 'password' ? '' : oldVal(input, name, options.value ?? '');
    let html = `<div class="field"><label for="${esc(name)}">${esc(label)}${required ? ' <span class="required">(wajib)</span>' : ''}</label>`;
    html += `<input id="${esc(name)}" name="${esc(name)}" type="${esc(type)}" value="${esc(value)}"${required ? ' required' : ''}`;
    for (const attr of ['min', 'max', 'step', 'minlength', 'maxlength', 'autocomplete', 'inputmode']) {
      if (options[attr] !== undefined) html += ` ${attr}="${esc(options[attr])}"`;
    }
    if (type === 'email') html += ' autocapitalize="none" spellcheck="false" autocorrect="off"';
    if (errors && errors[name]) html += ` aria-invalid="true" aria-describedby="${esc(name)}-error"`;
    html += `>${fieldError(name, errors)}</div>`;
    return html;
  }

  function selectField(name, label, choices, input, errors, fallback = '') {
    let html = `<div class="field"><label for="${esc(name)}">${esc(label)} <span class="required">(wajib)</span></label>`;
    html += `<select id="${esc(name)}" name="${esc(name)}" required${errors && errors[name] ? ` aria-invalid="true" aria-describedby="${esc(name)}-error"` : ''}>`;
    html += `<option value="">Pilih ${esc(label.toLowerCase())}</option>`;
    const current = String(oldVal(input, name, fallback));
    const entries = Array.isArray(choices) ? choices : Object.entries(choices);
    for (const [val, text] of entries) {
      html += `<option value="${esc(val)}"${current === String(val) ? ' selected' : ''}>${esc(text)}</option>`;
    }
    html += `</select>${fieldError(name, errors)}</div>`;
    return html;
  }

  function confirmField(label, id = 'confirm') {
    return `<div class="choice"><input id="${esc(id)}" type="checkbox" name="confirm" value="1" required><label for="${esc(id)}">${esc(label)}</label></div>`;
  }

  function tableStart(caption) {
    return `<div class="table-wrap" data-lenis-prevent tabindex="0" role="region" aria-label="${esc(caption)}"><table><caption>${esc(caption)}</caption>`;
  }

  function tableEnd() {
    return '</table></div>';
  }

  function statusBadge(status) {
    return `<span class="status status-${esc(status)}">${esc(statusLabel(status))}</span>`;
  }

  return {
    esc, url, postForm, fieldError, inputField, selectField, confirmField,
    tableStart, tableEnd, statusBadge, fmt, statusLabel, roleLabel, oldVal,
    formatDateTimeId, formatShortDateId,
  };
}

module.exports = { createViewHelpers };
