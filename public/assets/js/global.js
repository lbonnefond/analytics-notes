/* Vue globale multi-parcours — phase 2 (v5, recalcul MCC) */
(function () {
  'use strict';

  const TOKEN = window.APO_TOKEN;
  let DATA = null;
  const charts = [];
  const PALETTE = ['#2563eb', '#16a34a', '#d97706', '#7c3aed', '#dc2626', '#0891b2', '#db2777', '#65a30d'];
  const GLOBAL_GRAY = '#6b7280';
  const ANOM_LABELS = {
    ue_note_vide: 'Case(s) d\'épreuve(s) vide(s) — donnée manquante',
    ue_single_note: 'Une seule note notée (DEF + moyenne UE attendue non calculée)',
    sem_def_incoherent: 'DEF en UE mais incohérent au semestre'
  };

  /* ---------- mode de notes : PV original ou recalcul (MCC) ---------- */

  const hasRecalcul = () => !!(DATA && DATA.groups && DATA.groups.some((g) =>
    g.analysis && Array.isArray(g.analysis.recalculs) && g.analysis.recalculs.length > 0));
  let notesMode = 'pv';
  try {
    const saved = sessionStorage.getItem('apoNotesMode');
    if (saved === 'recalc' || saved === 'pv') notesMode = saved;
  } catch (e) { /* ignoré */ }

  // Bascule : IDs uniques par emplacement (classe .notes-toggle + data-role)
  let notesToggleSeq = 0;
  function notesToggleHtml() {
    if (!hasRecalcul()) return '';
    const uid = 'nt' + (++notesToggleSeq);
    return '<div class="toggle notes-toggle" data-nt="' + uid + '" title="Bascule entre les notes du PV et les notes recalculées depuis le MCC">' +
      '<button data-role="pv" class="' + (notesMode === 'pv' ? 'active' : '') + '">PV original</button>' +
      '<button data-role="recalc" class="' + (notesMode === 'recalc' ? 'active' : '') + '">Notes recalculées</button>' +
      '</div>';
  }

  function initNotesToggle(onChange) {
    document.querySelectorAll('.notes-toggle').forEach((box) => {
      if (box.__ntBound) {
        box.querySelector('[data-role="pv"]').classList.toggle('active', notesMode === 'pv');
        box.querySelector('[data-role="recalc"]').classList.toggle('active', notesMode === 'recalc');
        return;
      }
      box.__ntBound = true;
      const bPv = box.querySelector('[data-role="pv"]');
      const bRecalc = box.querySelector('[data-role="recalc"]');
      bPv.addEventListener('click', () => {
        if (notesMode === 'pv') return;
        notesMode = 'pv';
        try { sessionStorage.setItem('apoNotesMode', notesMode); } catch (e) { /* ignoré */ }
        onChange();
      });
      bRecalc.addEventListener('click', () => {
        if (notesMode === 'recalc') return;
        notesMode = 'recalc';
        try { sessionStorage.setItem('apoNotesMode', notesMode); } catch (e) { /* ignoré */ }
        onChange();
      });
    });
    document.querySelectorAll('.notes-toggle').forEach((box) => {
      box.querySelector('[data-role="pv"]').classList.toggle('active', notesMode === 'pv');
      box.querySelector('[data-role="recalc"]').classList.toggle('active', notesMode === 'recalc');
    });
  }

  /* ---------- helpers recalcul (par groupe) ---------- */

  function calcStats(arr) {
    const n = arr.length;
    if (!n) return { n: 0, mean: null, median: null, std: null, min: null, max: null };
    const sorted = arr.slice().sort((a, b) => a - b);
    const mean = arr.reduce((a, b) => a + b, 0) / n;
    const median = n % 2 ? sorted[(n - 1) / 2] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2;
    const variance = n > 1 ? arr.reduce((a, b) => a + (b - mean) * (b - mean), 0) / (n - 1) : 0;
    return { n, mean, median, std: Math.sqrt(variance), min: sorted[0], max: sorted[n - 1] };
  }

  function hist20(arr) {
    const counts = new Array(20).fill(0);
    for (const v of arr) {
      const c = Math.min(19, Math.max(0, Math.floor(Number(v))));
      counts[c]++;
    }
    return { labels: [...Array(20).keys()].map(String), counts };
  }

  // Médiane et écart-type depuis un histogramme 20 cases (approximation par
  // milieu de case — même approche que les KPIs backend sur notes brutes).
  function medianFromHist(hist) {
    const counts = (hist && hist.counts) || [];
    const total = counts.reduce((a, b) => a + b, 0);
    if (!total) return null;
    let cum = 0;
    for (let c = 0; c < counts.length; c++) {
      cum += counts[c];
      if (cum >= total / 2) return c + 0.5; // milieu de la case
    }
    return counts.length - 0.5;
  }

  function stdFromHist(hist) {
    const counts = (hist && hist.counts) || [];
    const total = counts.reduce((a, b) => a + b, 0);
    if (total < 2) return null;
    let sum = 0, sumSq = 0;
    for (let c = 0; c < counts.length; c++) {
      if (!counts[c]) continue;
      const x = c + 0.5;
      sum += x * counts[c];
      sumSq += x * x * counts[c];
    }
    const mean = sum / total;
    return Math.sqrt(Math.max(0, (sumSq - total * mean * mean) / (total - 1)));
  }

  // Histogramme global recalculé : fusion des histogrammes de tous les parcours
  function mergedRecalcHist() {
    const agg = recalcAggregates();
    if (!agg) return null;
    const counts = new Array(20).fill(0);
    for (const g of agg) {
      const hc = (g.semNote && g.semNote.hist && g.semNote.hist.counts) || [];
      for (let c = 0; c < 20; c++) counts[c] += hc[c] || 0;
    }
    return { labels: [...Array(20).keys()].map(String), counts };
  }

  // Agrégats recalculés par groupe (mémoïsés)
  let _recalcAgg = null;
  function recalcAggregates() {
    if (!hasRecalcul()) return null;
    if (_recalcAgg) return _recalcAgg;
    _recalcAgg = DATA.groups.map((g) => {
      const analysis = g.analysis || {};
      const students = analysis.students || [];
      const recalculs = (Array.isArray(analysis.recalculs)) ? analysis.recalculs : [];
      const all = [], adm = [];
      const rep = { ADM: 0, AJ: 0, DEF: 0 };
      for (let i = 0; i < students.length; i++) {
        const st = students[i];
        const rc = recalculs[i] || null;
        const rcUes = (rc && Array.isArray(rc.ues)) ? rc.ues : [];
        const sem = (rc && rc.semestre) || null;
        let semDef = !!(sem && sem.statut === 'DEF');
        if (!semDef) {
          const uesPv = st.ues || [];
          for (let k = 0; k < uesPv.length; k++) {
            const up = uesPv[k];
            const r = rcUes[k] || null;
            const stat = (r && r.statut) || (up && up.resultat) || null;
            if (stat === 'DEF') { semDef = true; break; }
          }
        }
        if (semDef) {
          rep.DEF++;
        } else if (sem && sem.moyenne !== null && sem.moyenne !== undefined) {
          all.push(Number(sem.moyenne));
          if (Number(sem.moyenne) >= 10) { rep.ADM++; adm.push(Number(sem.moyenne)); }
          else rep.AJ++;
        } else {
          const semPv = st.sem || {};
          if (semPv.resultat === 'DEF') rep.DEF++;
          else if (semPv.resultat === 'ADM') rep.ADM++;
          else rep.AJ++;
          if (semPv.note !== null && semPv.note !== undefined) {
            all.push(Number(semPv.note));
            if (Number(semPv.note) >= 10) adm.push(Number(semPv.note));
          }
        }
      }
      const sAll = calcStats(all);
      const sAdm = calcStats(adm);
      return {
        effectif: students.length,
        repartition: rep,
        semNote: { n: sAll.n, mean: sAll.mean, median: sAll.median, std: sAll.std, hist: hist20(all) },
        semNoteAdmis: { n: sAdm.n, mean: sAdm.mean, median: sAdm.median, std: sAdm.std }
      };
    });
    return _recalcAgg;
  }

  /* ---------- couleurs par parcours ---------- */

  let COLORS = PALETTE.slice();
  try {
    const savedC = JSON.parse(sessionStorage.getItem('apoColors') || 'null');
    if (Array.isArray(savedC) && savedC.length) COLORS = savedC;
  } catch (e) { /* ignoré */ }
  function colorOf(g) { return COLORS[g % COLORS.length] || PALETTE[g % PALETTE.length]; }
  function nameColored(label, g) {
    return '<span style="color:' + colorOf(g) + ';font-weight:600">' + esc(label) + '</span>';
  }

  /* ---------- seuils ---------- */

  let THRESH = { acqLow: 40, acqHigh: 80, sigma: 3 };
  try {
    const saved = JSON.parse(sessionStorage.getItem('apoThresh') || 'null');
    if (saved && [saved.acqLow, saved.acqHigh, saved.sigma].every((x) => typeof x === 'number')) THRESH = saved;
  } catch (e) { /* ignoré */ }

  const acqCls = (p) => (p === null || p === undefined ? '' : p < THRESH.acqLow ? 'bad' : p > THRESH.acqHigh ? 'good' : '');
  const sigmaCls = (v) => (v === null || v === undefined || isNaN(v) ? '' : v > THRESH.sigma ? 'bad' : '');

  function recolor() {
    const num = (el) => { const m = String(el.textContent || '').match(/-?\d+(?:[.,]\d+)?/); return m ? parseFloat(m[0].replace(',', '.')) : NaN; };
    document.querySelectorAll('.acq-cell').forEach((el) => { const p = num(el); el.classList.remove('bad', 'good'); const c = acqCls(p); if (!isNaN(p) && c) el.classList.add(c); });
    document.querySelectorAll('.sigma-cell').forEach((el) => { const v = num(el); el.classList.remove('bad', 'good'); const c = sigmaCls(v); if (!isNaN(v) && c) el.classList.add(c); });
  }

  /* ---------- utilitaires ---------- */

  const esc = (s) => String(s === null || s === undefined ? '' : s)
    .replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const fmt = (v, d) => {
    if (v === null || v === undefined || isNaN(v)) return '—';
    return Number(v).toFixed(d === undefined ? 2 : d).replace('.', ',');
  };

  function destroyAllCharts() {
    const seen = new Set();
    for (const c of charts) { if (!seen.has(c)) { seen.add(c); c.destroy(); } }
    charts.length = 0;
  }

  function badge(code) {
    if (!code) return '<span class="badge b-NA">—</span>';
    const up = String(code).toUpperCase();
    const known = ['ADM', 'ACQ', 'AJ', 'NACQ', 'DEF', 'DIS', 'ABJ', 'ABI', 'DISPENSE', 'SUBSTITUTION', 'SUGGERE', 'JURY_VALIDE'];
    const cls = known.indexOf(up) !== -1 ? 'b-' + up : 'b-NA';
    return '<span class="badge ' + cls + '">' + esc(code) + '</span>';
  }

  function examValue(ex) {
    if (ex.note !== null && ex.note !== undefined) return fmt(ex.note, 3);
    if (ex.raw) return badge(ex.raw);
    return '—';
  }

  function kpiCards(items) {
    return items.map((it) =>
      '<div class="card"><div class="t">' + it[0] + '</div>' +
      '<div class="v' + (it[3] ? ' ' + it[3] : '') + '">' + it[1] + '</div>' +
      (it[2] ? '<div class="s">' + it[2] + '</div>' : '') + '</div>'
    ).join('');
  }

  function niceCohort(niveau, semestre) {
    const mN = String(niveau || '').match(/(\d+)/);
    const mS = String(semestre || '').match(/(\d+)/);
    const an = mN ? mN[1] : '';
    const sem = mS ? mS[1] : '';
    if (!an && !sem) return '';
    return 'Licence ' + (an || '…') + ' — Semestre ' + (sem || '…');
  }

  function codesColorHtml(groups, isSpecific) {
    if (isSpecific) {
      return '<span class="mono" style="font-size:12px;color:' + colorOf(groups[0] ? groups[0].g : 0) + ';font-weight:600">' +
        esc(groups[0] ? (groups[0].fullCode || '') : '') + '</span>';
    }
    return '<span class="muted">codes : ' + groups.map((g) =>
      '<span class="mono" style="color:' + colorOf(g.g) + ';font-weight:600">' + esc(g.fullCode) + '</span>'
    ).join(' · ') + '</span>';
  }

  /* ---------- plugin lignes verticales ---------- */

  const vlines = {
    id: 'vlines',
    afterDatasetsDraw(chart) {
      const lines = (chart.options.plugins.vlines && chart.options.plugins.vlines.lines) || [];
      if (!lines.length) return;
      const x = chart.scales.x;
      const chartArea = chart.chartArea;
      if (!x || !chartArea) return;
      const ctx = chart.ctx;
      ctx.save();
      for (const l of lines) {
        const clamped = Math.max(0, Math.min(20, l.x));
        const px = x.left + (clamped / 20) * (x.right - x.left);
        ctx.strokeStyle = l.color;
        ctx.lineWidth = 1.6;
        ctx.setLineDash(l.dash || [6, 4]);
        ctx.beginPath();
        ctx.moveTo(px, chartArea.top);
        ctx.lineTo(px, chartArea.bottom);
        ctx.stroke();
        if (l.label) {
          ctx.setLineDash([]);
          ctx.fillStyle = l.color;
          ctx.font = '600 13px system-ui, sans-serif';
          const w = ctx.measureText(l.label).width;
          const lx = (px + 4 + w > chartArea.right) ? px - w - 6 : px + 4;
          const ly = chartArea.top + 14 + (l.offset || 0);
          ctx.fillText(l.label, lx, ly);
        }
      }
      ctx.restore();
    }
  };

  function vlinesFor(s) {
    if (!s) return [];
    const out = [];
    if (s.mean !== null && s.mean !== undefined) {
      out.push({ x: s.mean, color: '#111827', label: 'Moy. ' + fmt(s.mean) });
      if (s.std !== null && s.std !== undefined) {
        out.push({ x: s.mean - s.std, color: '#2563eb' });
        out.push({ x: s.mean + s.std, color: '#2563eb', label: '±σ', offset: 26 });
      }
    }
    if (s.median !== null && s.median !== undefined) {
      out.push({ x: s.median, color: '#7c3aed', label: 'Méd. ' + fmt(s.median), offset: 14 });
    }
    return out;
  }

  function hist(canvas, d, opts) {
    opts = opts || {};
    if (canvas.__chart) {
      const idx = charts.indexOf(canvas.__chart);
      if (idx !== -1) charts.splice(idx, 1);
      canvas.__chart.destroy();
    }
    const c = new Chart(canvas, {
      type: 'bar',
      data: {
        labels: (d.labels || []).map((l) => String(l)),
        datasets: [{
          label: opts.label || 'Effectif',
          data: d.counts || [],
          backgroundColor: opts.color || 'rgba(37,99,235,0.5)',
          borderColor: opts.color || 'rgba(37,99,235,0.95)',
          borderWidth: 1, barPercentage: 1, categoryPercentage: 1
        }]
      },
      options: {
        responsive: true, maintainAspectRatio: false,
        animation: { duration: 250 },
        scales: {
          x: {
            grid: { display: false }, ticks: { autoSkip: false, font: { size: 11 } },
            title: { display: true, text: 'Note /20 — [n ; n+1[', font: { size: 13 } }
          },
          y: {
            beginAtZero: true, ticks: { precision: 0, font: { size: 11 } },
            title: { display: true, text: 'Effectif', font: { size: 13 } }
          }
        },
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              title: (items) => 'Note [' + items[0].label + ' ; ' + (Number(items[0].label) + 1) + '[',
              label: (item) => 'Effectif : ' + item.raw
            }
          },
          vlines: { lines: opts.lines || [] }
        }
      }
    });
    canvas.__chart = c;
    charts.push(c);
    return c;
  }

  /* ---------- rendu ---------- */

  let semDistMode = 'abs';
  let semDistAdmis = false;

  function render() {
    try {
      renderInner();
    } catch (err) {
      const el = document.getElementById('main');
      if (el) {
        el.innerHTML = '<div class="warn" style="border-radius:10px;margin:0">⚠ <b>Erreur d\'affichage</b> : ' +
          esc(err && err.message ? err.message : String(err)) +
          '<br><span class="muted">' + esc(err && err.stack ? String(err.stack).split('\n').slice(0, 4).join(' | ') : '') + '</span></div>';
      }
      throw err;
    }
  }

  function renderInner() {
    destroyAllCharts();
    const meta = DATA.meta;
    const cohortTitle = (meta.niveau || meta.semestre) ? niceCohort(meta.niveau, meta.semestre) : '';
    document.getElementById('fileTitle').textContent = cohortTitle
      ? 'Vue globale — ' + cohortTitle + ' (' + meta.filesCount + ' parcours)'
      : 'Vue globale — ' + meta.filesCount + ' parcours';
    const bits = [meta.filesCount + ' fichiers'];
    const firstObj = (DATA.groups[0] && DATA.groups[0].meta && DATA.groups[0].meta.objetParsed) || null;
    if (firstObj && firstObj.annee) bits.push('Année ' + firstObj.annee);
    if (meta.redoublantSource) bits.push('Redoublants : ' + meta.redoublantSource);
    document.getElementById('fileMeta').textContent = bits.join('  ·  ');
    document.getElementById('exportAll').href = 'api/export.php?token=' + encodeURIComponent(TOKEN) + '&type=zip';
    const warns = meta.warnings || [];
    document.getElementById('warnings').innerHTML = warns.length
      ? '<details class="warn-box">' +
      '<summary>⚠ ' + warns.length + ' avertissement' + (warns.length > 1 ? 's' : '') + ' — cliquer pour dérouler</summary>' +
      warns.map((x) => '<div class="warn">⚠ ' + esc(x) + '</div>').join('') +
      '</details>'
      : '';

    document.getElementById('main').innerHTML =
      '<section><div class="section-head"><h2 style="margin:0">Source des notes</h2>' + notesToggleHtml() + '</div>' +
      (hasRecalcul()
        ? '<p class="muted" id="notesModeHint"></p>'
        : '<p class="muted">Recalcul MCC : aucune donnée de recalcul disponible.</p>') +
      '</section>' +
      kpisHtml() + semDistHtml() + byParcoursHtml() + groupsHtml() +
      sharedHtml() + sharedCardsHtml() + specificHtml() + specificCardsHtml() +
      redoublantsHtml() + semBorderlineHtml() + borderlineHtml() +
      absencesHtml() + examAbsencesHtml() + anomaliesHtml() +
      '<div class="footer">Vue globale générée le ' + esc(meta.generatedAt || '') + ' · données conservées 24 h</div>';

    initNotesToggle(() => { render(); });
    updateNotesModeHint();
    drawParcours();
    initSemToggle();
    drawShared();
    drawRedou();
    initListTabs();
    initAnomToggle();
    bindSubjectClicks();
    document.querySelectorAll('.student-row').forEach((tr) => {
      tr.addEventListener('click', () => openStudent(Number(tr.dataset.g), tr.dataset.id, tr.dataset.nom, tr.dataset.prenom));
    });
    document.querySelectorAll('#parcoursTable tbody tr').forEach((tr) => {
      tr.addEventListener('click', () => {
        location.href = 'analyse.php?token=' + encodeURIComponent(TOKEN) + '&g=' + tr.dataset.g;
      });
    });
    initSearch();
  }

  function updateNotesModeHint() {
    const hint = document.getElementById('notesModeHint');
    if (!hint) return;
    hint.textContent = notesMode === 'recalc'
      ? 'Les statistiques utilisent les notes recalculées (règles ABI/ABJ/DIS + décisions jury). Les sections « Matières » restent en données PV (agrégats non recalculables côté front).'
      : 'Les statistiques utilisent les notes du PV provisoire tels que publiés.';
  }

  function kpisHtml() {
    const agg = (notesMode === 'recalc') ? recalcAggregates() : null;
    const totalEff = agg ? agg.reduce((a, g) => a + g.effectif, 0) : DATA.global.kpis.effectif;
    const totalRep = agg
      ? { ADM: agg.reduce((a, g) => a + g.repartition.ADM, 0), AJ: agg.reduce((a, g) => a + g.repartition.AJ, 0), DEF: agg.reduce((a, g) => a + g.repartition.DEF, 0) }
      : (DATA.global.kpis.repartition || {});
    const allMeans = agg ? agg.flatMap((g) => g.semNote.n > 0 ? [g.semNote.mean] : []) : [];
    const R = DATA.global.redoublants || null;
    const rep = totalRep;
    const pct = (n) => totalEff ? (n / totalEff * 100).toFixed(1).replace('.', ',') + ' %' : '—';
    const items = [
      ['Effectif total', totalEff, 'étudiants'],
    ];
    if (R) items.push(['Redoublants', R.matched, 'présent(s) dans les fichiers']);
    items.push(
      ['ADM', rep.ADM || 0, pct(rep.ADM || 0)],
      ['AJ', rep.AJ || 0, pct(rep.AJ || 0)],
      ['DEF', rep.DEF || 0, pct(rep.DEF || 0)],
      ['Moyenne sem.', agg ? fmt(agg.reduce((a, g) => a + (g.semNote.mean || 0) * g.effectif, 0) / totalEff) : fmt(DATA.global.kpis.semNote.mean), 'n = ' + (agg ? agg.reduce((a, g) => a + g.semNote.n, 0) : (DATA.global.kpis.semNote.n || 0))],
      ['Médiane sem.', agg ? fmt(medianFromHist(mergedRecalcHist())) : fmt(DATA.global.kpis.semNote.median)],
      ['Écart-type sem.', agg ? fmt(stdFromHist(mergedRecalcHist())) : fmt(DATA.global.kpis.semNote.std)],
      ['Moyenne (admis)', agg ? fmt(agg.reduce((a, g) => a + (g.semNoteAdmis.mean || 0) * g.semNoteAdmis.n, 0) / Math.max(1, agg.reduce((a, g) => a + g.semNoteAdmis.n, 0))) : fmt(DATA.global.kpis.semNoteAdmis.mean), 'n = ' + (agg ? agg.reduce((a, g) => a + g.semNoteAdmis.n, 0) : (DATA.global.kpis.semNoteAdmis.n || 0))]
    );
    return '<section><div class="kpis-row">' + kpiCards(items) + '</div></section>';
  }

  function byParcoursHtml() {
    const agg = (notesMode === 'recalc') ? recalcAggregates() : null;
    const P = DATA.global.byParcours;
    const rows = P.map((p, i) => {
      const a = agg ? agg[i] : null;
      const eff = a ? a.effectif : p.effectif;
      const adm = a ? a.repartition.ADM : p.ADM;
      const aj = a ? a.repartition.AJ : p.AJ;
      const def = a ? a.repartition.DEF : p.DEF;
      const taux = eff ? (adm / eff * 100) : 0;
      const mean = a && a.semNote.n > 0 ? a.semNote.mean : p.mean;
      const med = a && a.semNote.n > 0 ? a.semNote.median : p.median;
      const std = a && a.semNote.n > 1 ? a.semNote.std : p.std;
      return '<tr class="clickable" data-g="' + i + '"><td>' + nameColored(p.label, i) + '</td><td class="muted mono">' + esc(p.fileName) + '</td>' +
        '<td>' + eff + '</td><td>' + adm + '</td><td>' + aj + '</td><td>' + def + '</td>' +
        '<td>' + fmt(taux, 1) + ' %</td><td>' + fmt(mean) + '</td><td>' + fmt(med) + '</td>' +
        '<td class="sigma-cell ' + sigmaCls(std) + '">' + fmt(std) + '</td></tr>';
    }).join('');
    return '<section><h2>Réussite par parcours</h2>' +
      '<div class="table-wrap"><table id="parcoursTable"><thead><tr><th>Parcours</th><th>Fichier</th><th>Eff.</th><th>ADM</th><th>AJ</th><th>DEF</th><th>Taux ADM</th><th>Moy.</th><th>Méd.</th><th>σ</th></tr></thead><tbody>' + rows + '</tbody></table></div>' +
      '<div class="chart-box" style="height:240px;margin-top:16px"><canvas id="parcoursCanvas"></canvas></div>' +
      '<p class="muted">Clic sur une ligne : analyse détaillée du parcours.</p></section>';
  }

  function drawParcours() {
    const agg = (notesMode === 'recalc') ? recalcAggregates() : null;
    const P = DATA.global.byParcours;
    const cv = document.getElementById('parcoursCanvas');
    if (!cv) return;
    const tauxData = P.map((p, i) => {
      if (!agg) return p.tauxAdm;
      const a = agg[i];
      return a.effectif ? (a.repartition.ADM / a.effectif * 100) : 0;
    });
    cv.__chart = new Chart(cv, {
      type: 'bar',
      data: {
        labels: P.map((p) => p.label),
        datasets: [{
          data: tauxData,
          backgroundColor: P.map((_, i) => colorOf(i)), barPercentage: 0.5, categoryPercentage: 0.9
        }]
      },
      options: {
        indexAxis: 'y', responsive: true, maintainAspectRatio: false,
        scales: { x: { beginAtZero: true, max: 100, title: { display: true, text: '% ADM', font: { size: 13 } }, ticks: { font: { size: 11 } } } },
        plugins: { legend: { display: false }, tooltip: { callbacks: { label: (it) => it.raw.toFixed(1) + ' % ADM' } } }
      }
    });
    charts.push(cv.__chart);
  }

  function semDistHtml() {
    return '<section><div class="section-head"><h2 style="margin:0">Distribution des notes du semestre</h2>' +
      '<div class="actions">' +
      '<div class="toggle"><button id="semNorm">Normalisé (%)</button><button id="semAbs" class="active">Effectifs bruts</button></div>' +
      '<div class="toggle"><button id="semAll" class="active">Tous</button><button id="semAdmis">Admis</button></div>' +
      '</div></div>' +
      '<div class="chart-box tall"><canvas id="semDistCanvas"></canvas></div>' +
      '<p class="muted">Effectifs bruts : barres empilées. Normalisé (%) : chaque parcours rapporté à 100 %.</p></section>';
  }

  function initSemToggle() {
    const bNorm = document.getElementById('semNorm');
    const bAbs = document.getElementById('semAbs');
    const bAll = document.getElementById('semAll');
    const bAdmis = document.getElementById('semAdmis');
    bNorm.addEventListener('click', () => { semDistMode = 'norm'; bNorm.classList.add('active'); bAbs.classList.remove('active'); drawSemDist(); });
    bAbs.addEventListener('click', () => { semDistMode = 'abs'; bAbs.classList.add('active'); bNorm.classList.remove('active'); drawSemDist(); });
    bAll.addEventListener('click', () => { semDistAdmis = false; bAll.classList.add('active'); bAdmis.classList.remove('active'); drawSemDist(); });
    bAdmis.addEventListener('click', () => { semDistAdmis = true; bAdmis.classList.add('active'); bAll.classList.remove('active'); drawSemDist(); });
    drawSemDist();
  }

  function drawSemDist() {
    const cv = document.getElementById('semDistCanvas');
    if (!cv) return;
    if (cv.__chart) { const idx = charts.indexOf(cv.__chart); if (idx !== -1) charts.splice(idx, 1); cv.__chart.destroy(); }
    const labels = [...Array(20).keys()].map(String);
    const agg = (notesMode === 'recalc') ? recalcAggregates() : null;
    if (semDistMode === 'norm') {
      const datasets = DATA.groups.map((g, i) => {
        let counts;
        if (agg && agg[i].semNote.hist) {
          counts = agg[i].semNote.hist.counts;
        } else {
          const k = g.analysis.kpis || {};
          const d = semDistAdmis ? k.histSemAdmis : k.histSem;
          counts = d.counts || [];
        }
        const total = counts.reduce((a, b) => a + b, 0);
        return {
          label: g.label, data: counts.map((c) => total > 0 ? c / total * 100 : 0),
          backgroundColor: colorOf(i) + 'cc', borderColor: colorOf(i), borderWidth: 1, barPercentage: 0.8, categoryPercentage: 0.9
        };
      });
      cv.__chart = new Chart(cv, {
        type: 'bar', data: { labels, datasets },
        options: {
          responsive: true, maintainAspectRatio: false,
          scales: {
            x: { ticks: { autoSkip: false, font: { size: 11 } }, title: { display: true, text: 'Note /20 — [n ; n+1[', font: { size: 13 } } },
            y: { beginAtZero: true, title: { display: true, text: '% des étudiants du parcours', font: { size: 13 } } }
          },
          plugins: {
            legend: { position: 'top', labels: { boxWidth: 12 } },
            tooltip: { callbacks: { title: (it) => 'Note [' + it.label + ' ; ' + (Number(it.label) + 1) + '[', label: (it) => it.dataset.label + ' : ' + it.raw.toFixed(1) + ' %' } }
          }
        }
      });
    } else {
      const datasets = DATA.groups.map((g, i) => {
        let counts;
        if (agg && agg[i].semNote.hist) {
          counts = agg[i].semNote.hist.counts;
        } else {
          const k = g.analysis.kpis || {};
          const d = semDistAdmis ? k.histSemAdmis : k.histSem;
          counts = d.counts || [];
        }
        return { label: g.label, data: counts.slice(), backgroundColor: colorOf(i), stack: 's', barPercentage: 1, categoryPercentage: 1 };
      });
      cv.__chart = new Chart(cv, {
        type: 'bar', data: { labels, datasets },
        options: {
          responsive: true, maintainAspectRatio: false,
          scales: {
            x: { stacked: true, ticks: { autoSkip: false, font: { size: 11 } }, title: { display: true, text: 'Note /20', font: { size: 13 } } },
            y: { stacked: true, beginAtZero: true, ticks: { precision: 0, font: { size: 11 } }, title: { display: true, text: 'Effectif', font: { size: 13 } } }
          },
          plugins: {
            legend: { position: 'top', labels: { boxWidth: 12 } },
            tooltip: { callbacks: { title: (it) => 'Note [' + it.label + ' ; ' + (Number(it.label) + 1) + '[', label: (it) => it.dataset.label + ' : ' + it.raw } }
          }
        }
      });
    }
    charts.push(cv.__chart);
  }

  /* ---------- sections matières (PV, non recalculées) ---------- */

  function sharedHtml() {
    const S = DATA.global.sharedSubjects;
    const mode = DATA.global.matchMode || 'code4';
    const modeLabel = { code4: 'les 4 derniers caractères du code + le 1er mot du nom de la matière', code2: 'les 2 derniers caractères du code', name: 'le nom de la matière', full: 'le code complet' }[mode] || mode;
    if (!S.length) return '<section><h2>Matières partagées</h2><p class="muted">Aucune matière commune détectée entre les parcours.</p></section>';
    const body = S.map((s, idx) => {
      const c = s.combined;
      const namesTxt = (s.names && s.names.length) ? s.names.join(' / ') : (s.name || s.code);
      return '<tr class="clickable" data-kind="shared" data-idx="' + idx + '">' +
        '<td>' + esc(namesTxt) + '<br>' + codesColorHtml(s.groups, false) + '</td>' +
        '<td>' + c.effectif + '</td>' +
        '<td class="acq-cell ' + acqCls(c.acqPct) + '">' + (c.acqPct === null ? '—' : c.acqPct + ' %') + '</td>' +
        '<td>' + fmt(c.mean) + '</td><td>' + fmt(c.median) + '</td>' +
        '<td class="sigma-cell ' + sigmaCls(c.std) + '">' + fmt(c.std) + '</td>' +
        '</tr>';
    }).join('');
    return '<section><h2>Matières communes (présentes dans au moins 2 parcours)</h2>' +
      '<p class="muted">Identification par ' + modeLabel + '. Statistiques combinées (données PV). Clic sur une ligne : analyse détaillée.</p>' +
      '<div class="table-wrap"><table><thead><tr><th>Matière</th><th>Eff. total</th><th>ACQ %</th><th>Moy.</th><th>Méd.</th><th>σ</th></tr></thead><tbody>' + body + '</tbody></table></div>' +
      '<div class="chart-box" style="height:' + Math.max(320, S.length * 44 + 80) + 'px;margin-top:16px"><canvas id="sharedCanvas"></canvas></div>' +
      '<p class="muted">Comparatif des moyennes par parcours.</p></section>';
  }

  function drawShared() {
    const S = DATA.global.sharedSubjects;
    const cv = document.getElementById('sharedCanvas');
    if (!cv || !S.length) return;
    cv.__chart = new Chart(cv, {
      type: 'bar',
      data: {
        labels: S.map((s) => (s.name || s.code)),
        datasets: DATA.groups.map((g, i) => ({
          label: g.label,
          data: S.map((s) => { const gr = s.groups.find((x) => x.g === i); return gr ? gr.mean : null; }),
          backgroundColor: colorOf(i), barPercentage: 0.95, categoryPercentage: 0.9
        }))
      },
      options: {
        indexAxis: 'y', responsive: true, maintainAspectRatio: false,
        scales: {
          x: { min: 0, max: 20, title: { display: true, text: 'Moyenne /20', font: { size: 13 } }, ticks: { font: { size: 11 } } },
          y: { ticks: { font: { size: 11 } } }
        },
        plugins: { legend: { position: 'top', labels: { boxWidth: 12 } } }
      }
    });
    charts.push(cv.__chart);
  }

  function sharedCardsHtml() {
    const S = DATA.global.sharedSubjects;
    if (!S.length) return '';
    const cards = S.map((s, idx) => {
      const parcoursNames = (s.groups || []).map((g) => nameColored(g.label, g.g)).join(', ');
      return '<a class="ue-card" data-kind="shared" data-idx="' + idx + '">' +
        '<div class="name">' + esc(s.name || s.code) + '</div>' +
        '<div class="code">' + (s.groups || []).length + ' parcours · ' + parcoursNames + '</div>' +
        '</a>';
    }).join('');
    return '<section><h2>Matières communes — analyse détaillée</h2>' +
      '<p class="muted">Cliquer pour ouvrir l\'analyse (données PV).</p>' +
      '<div class="ue-grid">' + cards + '</div></section>';
  }

  function specificHtml() {
    const L = DATA.global.specificSubjects;
    if (!L.length) return '';
    const rows = L.map((s, idx) =>
      '<tr class="clickable" data-kind="specific" data-idx="' + idx + '">' +
      '<td class="mono" style="color:' + colorOf(s.g) + ';font-weight:600">' + esc(s.fullCode || s.code) + '</td>' +
      '<td>' + esc(s.name || '—') + '</td><td>' + nameColored(s.label, s.g) + '</td>' +
      '<td>' + s.effectif + '</td>' +
      '<td class="acq-cell ' + acqCls(s.acqPct) + '">' + (s.acqPct === null ? '—' : s.acqPct + ' %') + '</td>' +
      '<td>' + fmt(s.mean) + '</td>' +
      '</tr>'
    ).join('');
    return '<section><h2>Matières spécifiques à un seul parcours</h2>' +
      '<p class="muted">Données PV. Clic sur une ligne : analyse détaillée.</p>' +
      '<div class="table-wrap"><table><thead><tr><th>Code</th><th>Matière</th><th>Parcours</th><th>Eff.</th><th>ACQ %</th><th>Moy.</th></tr></thead><tbody>' + rows + '</tbody></table></div></section>';
  }

  function specificCardsHtml() {
    const L = DATA.global.specificSubjects;
    if (!L.length) return '';
    const cards = L.map((s, idx) =>
      '<a class="ue-card" data-kind="specific" data-idx="' + idx + '">' +
      '<div class="name">' + esc(s.name || s.code) + '</div>' +
      '<div class="code">' + nameColored(s.label, s.g) + '</div>' +
      '</a>'
    ).join('');
    return '<section><h2>Matières spécifiques — analyse détaillée</h2>' +
      '<p class="muted">Cliquer pour ouvrir l\'analyse (données PV).</p>' +
      '<div class="ue-grid">' + cards + '</div></section>';
  }

  function bindSubjectClicks() {
    document.querySelectorAll('[data-kind]').forEach((el) => {
      el.addEventListener('click', () => openSubjectDetail(el.dataset.kind, Number(el.dataset.idx)));
    });
  }

  /* ---------- analyse détaillée d'une matière (PV) ---------- */

  function openSubjectDetail(kind, idx) {
    let title, codesHtml, combined, perProgram, examsList, subLine;
    if (kind === 'shared') {
      const s = DATA.global.sharedSubjects[idx];
      title = (s.names && s.names.length) ? s.names.join(' / ') : (s.name || s.code);
      combined = s.combined;
      perProgram = s.groups;
      examsList = null;
      codesHtml = codesColorHtml(s.groups, false);
      subLine = (s.groups || []).length + ' parcours · matching ' + esc(DATA.global.matchMode || 'code4');
    } else {
      const s = DATA.global.specificSubjects[idx];
      title = s.name || s.code;
      combined = { effectif: s.effectif, admis: s.admis, acqPct: s.acqPct, mean: s.mean, median: s.median, std: s.std, hist: s.hist };
      perProgram = null;
      examsList = s.exams || [];
      codesHtml = codesColorHtml([{ g: s.g, fullCode: s.fullCode || s.code }], true);
      subLine = nameColored(s.label, s.g) + ' · matière spécifique à ce parcours';
    }

    let body =
      '<h2>' + esc(title) + ' <span class="mono" style="font-weight:normal;font-size:13px">' + codesHtml + '</span></h2>' +
      '<div class="muted" style="margin:0 0 12px">' + subLine + '</div>' +
      '<h3>' + (perProgram ? 'Global (tous les étudiants de la matière)' : 'Notes de l\'UE') + '</h3>' +
      '<div class="cards">' + kpiCards([
        ['Effectif', combined.effectif],
        ['Admis (≥10)', combined.admis, combined.effectif ? (combined.admis / combined.effectif * 100).toFixed(1).replace('.', ',') + ' %' : ''],
        ['ACQ %', combined.acqPct === null ? '—' : combined.acqPct + ' %'],
        ['Moyenne /20', fmt(combined.mean)],
        ['Médiane', fmt(combined.median)],
        ['Écart-type', fmt(combined.std), '', (combined.std !== null && combined.std !== undefined) ? 'class="sigma-cell ' + sigmaCls(combined.std) + '"' : 'class="sigma-cell"']
      ]) + '</div>' +
      '<div class="chart-box" style="margin-top:14px"><canvas id="subjGlobalCanvas"></canvas></div>';

    if (perProgram) {
      const pRows = perProgram.map((p) =>
        '<tr><td>' + nameColored(p.label, p.g) + '</td>' +
        '<td>' + p.effectif + '</td>' +
        '<td class="acq-cell ' + acqCls(p.acqPct) + '">' + (p.acqPct === null ? '—' : p.acqPct + ' %') + '</td>' +
        '<td>' + fmt(p.mean) + '</td><td>' + fmt(p.median) + '</td>' +
        '<td class="sigma-cell ' + sigmaCls(p.std) + '">' + fmt(p.std) + '</td></tr>'
      ).join('');
      body += '<div class="table-wrap" style="margin:14px 0">' +
        '<table><thead><tr><th>Parcours</th><th>Eff.</th><th>ACQ %</th><th>Moy.</th><th>Méd.</th><th>σ</th></tr></thead><tbody>' + pRows + '</tbody></table></div>';
      body += '<h3>Parcours</h3><div class="exams-grid">' + perProgram.map((p) =>
        '<div class="exam-card">' +
        '<div class="name">' + nameColored(p.label, p.g) + '</div>' +
        '<div class="row"><span>Eff. <b>' + p.effectif + '</b></span><span class="acq-cell ' + acqCls(p.acqPct) + '">ACQ <b>' + (p.acqPct === null ? '—' : p.acqPct + ' %') + '</b></span></div>' +
        '<div class="row"><span>Moy. <b>' + fmt(p.mean) + '</b></span><span class="sigma-cell ' + sigmaCls(p.std) + '">σ <b>' + fmt(p.std) + '</b></span></div>' +
        '<div class="exam-mini"><canvas></canvas></div>' +
        '</div>'
      ).join('') + '</div>';
    } else {
      body += '<h3>Épreuves</h3><div class="exams-grid">' + examsList.map((ex) =>
        '<div class="exam-card">' +
        '<div class="code">' + esc(ex.code || '—') + '</div>' +
        '<div class="name">' + esc(ex.name || 'Épreuve') + '</div>' +
        '<div class="row"><span>n = <b>' + ((ex.stats && ex.stats.n) || 0) + '</b></span><span>moy. <b>' + fmt(ex.stats ? ex.stats.mean : null) + '</b></span></div>' +
        '<div class="exam-mini"><canvas></canvas></div>' +
        (ex.rawCounts && Object.keys(ex.rawCounts).length
          ? '<div class="muted raws">' + Object.entries(ex.rawCounts).map(([k, v]) => esc(k) + ' × ' + v).join(' · ') + '</div>'
          : '') +
        '</div>'
      ).join('') + '</div>';
    }

    document.getElementById('modalContent').innerHTML = body;
    document.getElementById('modal').classList.remove('hidden');

    hist(document.getElementById('subjGlobalCanvas'), combined.hist, { lines: vlinesFor(combined), color: GLOBAL_GRAY + 'aa', borderColor: GLOBAL_GRAY });
    const grid = document.querySelector('#modalContent .exams-grid');
    if (grid) {
      grid.querySelectorAll('.exam-card canvas').forEach((cv, i) => {
        const sData = perProgram ? perProgram[i] : (examsList[i] || {});
        hist(cv, (sData && sData.hist) || { labels: [], counts: [] },
          { lines: vlinesFor(sData && sData.stats ? sData.stats : null), color: colorOf((perProgram ? sData.g : 0) % COLORS.length) + '66', borderColor: colorOf((perProgram ? sData.g : 0) % COLORS.length) });
      });
    }
  }

  /* ---------- redoublants ---------- */

  function redoublantsHtml() {
    const R = DATA.global.redoublants;
    if (!R) return '';
    const rows = R.byGroup.map((r) =>
      '<tr><td>' + nameColored(r.label, r.g) + '</td><td>' + r.matched + '</td><td>' + r.ADM + '</td><td>' + r.AJ + '</td><td>' + r.DEF + '</td>' +
      '<td>' + fmt(r.tauxAdm, 1) + ' %</td><td>' + fmt(r.mean) + '</td><td>' + fmt(r.median) + '</td>' +
      '<td class="sigma-cell ' + sigmaCls(r.std) + '">' + fmt(r.std) + '</td></tr>'
    ).join('');
    return '<section><h2>Redoublants par parcours — ' + R.matched + ' présent(s) sur ' + R.requested + ' identifiant(s) fournis</h2>' +
      '<div class="table-wrap"><table><thead><tr><th>Parcours</th><th>Red. présents</th><th>ADM</th><th>AJ</th><th>DEF</th><th>Taux ADM (red.)</th><th>Moy.</th><th>Méd.</th><th>σ</th></tr></thead><tbody>' + rows + '</tbody></table></div>' +
      '<div class="chart-box" style="height:240px;margin-top:16px"><canvas id="redouCanvas"></canvas></div>' +
      '<p class="muted">Comparaison du taux ADM : redoublants vs tous les étudiants, par parcours (données PV).</p></section>';
  }

  function drawRedou() {
    const R = DATA.global.redoublants;
    const cv = document.getElementById('redouCanvas');
    if (!R || !cv) return;
    const idx = R.byGroup.map((r) => DATA.global.byParcours.findIndex((p) => p.label === r.label));
    cv.__chart = new Chart(cv, {
      type: 'bar',
      data: {
        labels: R.byGroup.map((r) => r.label),
        datasets: [
          { label: 'Tous les étudiants', data: idx.map((i) => (i >= 0 ? DATA.global.byParcours[i].tauxAdm : null)), backgroundColor: '#94a3b8' },
          { label: 'Redoublants', data: R.byGroup.map((r) => r.tauxAdm), backgroundColor: '#7c3aed' }
        ]
      },
      options: {
        indexAxis: 'y', responsive: true, maintainAspectRatio: false,
        scales: { x: { beginAtZero: true, max: 100, title: { display: true, text: '% ADM', font: { size: 13 } }, ticks: { font: { size: 11 } } } },
        plugins: { legend: { position: 'top', labels: { boxWidth: 12 } } }
      }
    });
    charts.push(cv.__chart);
  }

  /* ---------- listes jury ---------- */

  function listTabsHtml(tableId, counts, total) {
    return '<div class="tabs" data-table="' + tableId + '">' +
      '<button class="tab active" data-g="-1">Tous les parcours (' + total + ')</button>' +
      DATA.groups.map((g, i) => '<button class="tab" data-g="' + i + '">' + esc(g.label) + ' (' + counts[i] + ')</button>').join('') +
      '</div>';
  }

  function absencesHtml() {
    const list = DATA.global.absences || [];
    const counts = DATA.groups.map((g, i) => list.filter((r) => r.g === i).length);
    const cnt = (v) => '<td' + (Number(v) === 1 ? ' style="color:#dc2626;font-weight:700"' : '') + '>' + v + '</td>';
    const rows = list.map((r) =>
      '<tr class="clickable student-row" data-g="' + r.g + '" data-id="' + esc(r.id) + '" data-nom="' + esc(r.nom) + '" data-prenom="' + esc(r.prenom) + '">' +
      '<td>' + nameColored(r.label, r.g) + '</td><td class="mono">' + esc(r.id) + '</td><td>' + esc(r.nom) + '</td><td>' + esc(r.prenom) + '</td>' +
      cnt(r.DIS) + cnt(r.ABJ) + cnt(r.ABI) + '</tr>'
    ).join('');
    return '<section><div class="section-head"><h2 style="margin:0">Défaillants avec absences</h2>' +
      '<a class="btn small" href="api/export.php?token=' + encodeURIComponent(TOKEN) + '&type=csvg:absences">CSV</a></div>' +
      listTabsHtml('absTable', counts, list.length) +
      (list.length
        ? '<div class="table-wrap"><table id="absTable"><thead><tr><th>Parcours</th><th>N°Etu</th><th>Nom</th><th>Prénom</th><th>DIS</th><th>ABJ</th><th>ABI</th></tr></thead><tbody>' + rows + '</tbody></table></div>'
        : '<p class="muted">Aucun étudiant.</p>') +
      '<p class="muted">Clic sur une ligne : fiche de l\'étudiant.</p></section>';
  }

  function examAbsencesHtml() {
    const subjects = [];
    (DATA.global.sharedSubjects || []).forEach((s) => {
      const name = (s.names && s.names.length) ? s.names.join(' / ') : (s.name || s.code);
      subjects.push({ name, groups: (s.groups || []).map((p) => ({ label: p.label, g: p.g, exams: p.exams || [] })) });
    });
    (DATA.global.specificSubjects || []).forEach((s) => {
      subjects.push({ name: s.name || s.code, groups: [{ label: s.label, g: s.g, exams: s.exams || [] }] });
    });
    if (!subjects.length) return '';
    const rows = subjects.map((subj) => {
      const examMap = {};
      subj.groups.forEach((p) => {
        (p.exams || []).forEach((ex, idx) => {
          const key = ex.name || ex.code || ('Épreuve ' + (idx + 1));
          if (!examMap[key]) examMap[key] = { display: ex.name || ex.code || ('Épreuve ' + (idx + 1)), DIS: 0, ABI: 0, ABJ: 0 };
          Object.entries(ex.rawCounts || {}).forEach(([code, n]) => {
            const c = Number(n) || 0;
            if (code === 'DIS') examMap[key].DIS += c;
            else if (code === 'ABI') examMap[key].ABI += c;
            else if (code === 'ABJ') examMap[key].ABJ += c;
          });
        });
      });
      const parcours = subj.groups.map((p) => nameColored(p.label, p.g)).join(', ');
      const examBlocks = Object.values(examMap).map((c) => {
        // Couleur par code : ABJ vert, ABI orange, DIS violet (aligné app.js).
        const ABJ_COLOR = '#16a34a';
        const ABI_COLOR = '#d97706';
        const DIS_COLOR = '#7c3aed';
        const parts = [];
        if (c.DIS) parts.push('<span style="color:' + DIS_COLOR + ';font-weight:600">DIS ' + c.DIS + '</span>');
        if (c.ABI) parts.push('<span style="color:' + ABI_COLOR + ';font-weight:600">ABI ' + c.ABI + '</span>');
        if (c.ABJ) parts.push('<span style="color:' + ABJ_COLOR + ';font-weight:600">ABJ ' + c.ABJ + '</span>');
        const has = parts.length > 0;
        return '<div class="exam-abs-block"><div class="exam-abs-name">' + esc(c.display) + '</div>' +
          '<div class="' + (has ? 'exam-abs-yes' : 'exam-abs-no') + '">' + (has ? parts.join(' · ') : 'aucune absence') + '</div></div>';
      }).join('');
      return '<tr><td>' + esc(subj.name) + '</td><td>' + parcours + '</td>' +
        '<td class="exam-abs-cell">' + (examBlocks || '<span class="muted">Aucune épreuve</span>') + '</td></tr>';
    }).join('');
    return '<section><div class="section-head"><h2 style="margin:0">Absences par épreuve (DIS / ABI / ABJ)</h2></div>' +
      '<p class="muted">Données PV. Une matière par ligne.</p>' +
      '<div class="table-wrap"><table id="examAbsTable"><thead><tr><th>Matière</th><th>Parcours</th><th>Épreuves</th></tr></thead><tbody>' + rows + '</tbody></table></div></section>';
  }

  function semBorderlineHtml() {
    const list = DATA.global.semBorderline || [];
    const counts = DATA.groups.map((g, i) => list.filter((r) => r.g === i).length);
    const rows = list.map((r) =>
      '<tr class="clickable student-row" data-g="' + r.g + '" data-id="' + esc(r.id) + '" data-nom="' + esc(r.nom) + '" data-prenom="' + esc(r.prenom) + '">' +
      '<td>' + nameColored(r.label, r.g) + '</td><td class="mono">' + esc(r.id) + '</td><td>' + esc(r.nom) + '</td><td>' + esc(r.prenom) + '</td>' +
      '<td>' + fmt(r.note, 3) + '</td><td>' + badge(r.resultat) + '</td></tr>'
    ).join('');
    return '<section><div class="section-head"><h2 style="margin:0">Notes de semestre entre 9,95 et 10</h2>' +
      '<a class="btn small" href="api/export.php?token=' + encodeURIComponent(TOKEN) + '&type=csvg:sem_borderline">CSV</a></div>' +
      listTabsHtml('semBlTable', counts, list.length) +
      (list.length
        ? '<div class="table-wrap"><table id="semBlTable"><thead><tr><th>Parcours</th><th>N°Etu</th><th>Nom</th><th>Prénom</th><th>Note sem.</th><th>Résultat</th></tr></thead><tbody>' + rows + '</tbody></table></div>'
        : '<p class="muted">Aucun étudiant.</p>') +
      '<p class="muted">Clic sur une ligne : fiche de l\'étudiant.</p></section>';
  }

  function borderlineHtml() {
    const list = DATA.global.borderline || [];
    const counts = DATA.groups.map((g, i) => list.filter((r) => r.g === i).length);
    const rows = list.map((r) =>
      '<tr class="clickable student-row" data-g="' + r.g + '" data-id="' + esc(r.id) + '" data-nom="' + esc(r.nom) + '" data-prenom="' + esc(r.prenom) + '">' +
      '<td>' + nameColored(r.label, r.g) + '</td><td class="mono">' + esc(r.id) + '</td><td>' + esc(r.nom) + '</td><td>' + esc(r.prenom) + '</td>' +
      '<td>' + fmt(r.note, 3) + '</td><td class="mono">' + esc(r.ueCode) + '</td><td>' + esc(r.ueName) + '</td></tr>'
    ).join('');
    return '<section><div class="section-head"><h2 style="margin:0">Notes de l\'UE entre 9,95 et 10</h2>' +
      '<a class="btn small" href="api/export.php?token=' + encodeURIComponent(TOKEN) + '&type=csvg:borderline">CSV</a></div>' +
      listTabsHtml('blTable', counts, list.length) +
      (list.length
        ? '<div class="table-wrap"><table id="blTable"><thead><tr><th>Parcours</th><th>N°Etu</th><th>Nom</th><th>Prénom</th><th>Note</th><th>CODE UE</th><th>Matière</th></tr></thead><tbody>' + rows + '</tbody></table></div>'
        : '<p class="muted">Aucun étudiant.</p>') +
      '<p class="muted">Clic sur une ligne : fiche de l\'étudiant.</p></section>';
  }

  /* ---------- anomalies ---------- */

  function anomaliesHtml() {
    const A = DATA.global.anomalies || [];
    const counts = DATA.global.anomalyCounts || {};
    if (!A.length) return '';
    const byStudent = {};
    for (const a of A) {
      const key = a.g + '|' + a.id;
      if (!byStudent[key]) byStudent[key] = { g: a.g, label: a.label, id: a.id, nom: a.nom, prenom: a.prenom, issues: [] };
      byStudent[key].issues.push(a);
    }
    const students = Object.values(byStudent);
    const rows = students.map((s) =>
      '<tr class="clickable student-row" data-g="' + s.g + '" data-id="' + esc(s.id) + '" data-nom="' + esc(s.nom) + '" data-prenom="' + esc(s.prenom) + '">' +
      '<td>' + nameColored(s.label, s.g) + '</td>' +
      '<td class="mono">' + esc(s.id) + '</td><td>' + esc(s.nom) + '</td><td>' + esc(s.prenom) + '</td>' +
      '<td>' + s.issues.map((a) =>
        (a.ueName ? '<div>' + esc(a.ueName) + '</div>' : '') +
        '<div class="muted">' + esc(a.message) + '</div>'
      ).join('') + '</td></tr>'
    ).join('');
    const tabCounts = DATA.groups.map((g, i) => students.filter((s) => s.g === i).length);
    return '<section class="anom-section">' +
      '<div class="section-head"><h2 style="margin:0">Contrôles PV provisoire <span class="muted" style="font-weight:normal">(à masquer pour un PV définitif)</span></h2>' +
      '<button class="btn small ghost" id="anomToggle">Masquer</button></div>' +
      '<p class="muted">' +
      esc(ANOM_LABELS.ue_note_vide) + ' : ' + (counts.ue_note_vide || 0) + ' · ' +
      esc(ANOM_LABELS.ue_single_note) + ' : ' + (counts.ue_single_note || 0) + ' · ' +
      esc(ANOM_LABELS.sem_def_incoherent) + ' : ' + (counts.sem_def_incoherent || 0) +
      '</p>' +
      '<div class="tabs" data-table="anomTable">' +
      '<button class="tab active" data-g="-1">Tous (' + students.length + ')</button>' +
      DATA.groups.map((g, i) => '<button class="tab" data-g="' + i + '">' + esc(g.label) + ' (' + tabCounts[i] + ')</button>').join('') +
      '</div>' +
      '<div class="table-wrap" id="anomTableWrap"><table id="anomTable"><thead><tr><th>Parcours</th><th>N°Etu</th><th>Nom</th><th>Prénom</th><th>Problème(s)</th></tr></thead><tbody>' + rows + '</tbody></table></div>' +
      '</section>';
  }

  function initAnomToggle() {
    const btn = document.getElementById('anomToggle');
    if (!btn) return;
    const wrap = document.getElementById('anomTableWrap');
    if (!wrap) return;
    btn.addEventListener('click', () => {
      const hidden = wrap.style.display === 'none';
      wrap.style.display = hidden ? '' : 'none';
      btn.textContent = hidden ? 'Masquer' : 'Afficher';
    });
  }

  function initListTabs() {
    document.querySelectorAll('.tabs').forEach((tabsEl) => {
      const table = document.getElementById(tabsEl.dataset.table);
      if (!table) return;
      tabsEl.querySelectorAll('.tab').forEach((tab) => {
        tab.addEventListener('click', () => {
          tabsEl.querySelectorAll('.tab').forEach((t) => t.classList.remove('active'));
          tab.classList.add('active');
          const v = tab.dataset.g;
          table.querySelectorAll('tbody tr').forEach((tr) => {
            tr.style.display = (v === '-1' || String(tr.dataset.g) === v) ? '' : 'none';
          });
        });
      });
    });
  }

  function groupsHtml() {
    const agg = (notesMode === 'recalc') ? recalcAggregates() : null;
    return '<section><h2>Parcours — ouvrir l\'analyse détaillée</h2><div class="ue-grid">' +
      DATA.groups.map((g, i) => {
        const k = g.analysis.kpis || {};
        const a = agg ? agg[i] : null;
        const eff = a ? a.effectif : (k.effectif || 0);
        const adm = a && a.repartition.ADM ? Math.round(a.repartition.ADM / eff * 100) : (eff ? Math.round((k.repartition || {}).ADM / eff * 100) : 0);
        const moySem = a && a.semNote.n > 0 ? fmt(a.semNote.mean) : fmt(k.semNote.mean);
        return '<a class="ue-card" href="analyse.php?token=' + encodeURIComponent(TOKEN) + '&g=' + i + '">' +
          '<div class="code">' + esc(g.fileName) + '</div>' +
          '<div class="name">' + nameColored(g.label, i) + '</div>' +
          '<div class="row"><span>Eff. <b>' + eff + '</b></span><span>ADM <b>' + adm + ' %</b></span></div>' +
          '<div class="row"><span>Moy. sem. <b>' + moySem + '</b></span><span>' + ((g.analysis.ues || []).length) + ' UE</span></div>' +
          '</a>';
      }).join('') + '</div></section>';
  }

  /* ---------- fiche étudiant (avec colonnes recalculées) ---------- */

  function problemUeCodes(gi, studentId) {
    const codes = new Set();
    for (const a of (DATA.global.anomalies || [])) {
      if (a.g === gi && a.id === studentId && a.ueCode) codes.add(a.ueCode);
    }
    return codes;
  }

  const TRAIT_LABELS = {
    abi_sc_zero: 'ABI sur SC → 0',
    abi_ac_def: 'ABI sur AC → DEF',
    note: 'Note conservée',
    abj_sc_exclue: 'ABJ sur SC → retirée',
    abj_ac_def_confirme: 'ABJ sur AC → DEF confirmé',
    manquante_exclue: 'Épreuve manquante → exclue',
    non_matchee: 'Sans correspondance MCC'
  };
  const traitLabel = (t) => TRAIT_LABELS[t] || String(t || '').replace(/_/g, ' ');

  function openStudent(gi, id, nom, prenom) {
    try {
      openStudentInner(gi, id, nom, prenom);
    } catch (err) {
      alert('Erreur lors de l\'ouverture de la fiche : ' + (err && err.message ? err.message : String(err)) +
        '\n\nDétail : ' + (err && err.stack ? String(err.stack).split('\n').slice(0, 3).join(' | ') : ''));
      throw err;
    }
  }

  function openStudentInner(gi, id, nom, prenom) {
    const analysis = (DATA.groups[gi] || {}).analysis || {};
    const students = analysis.students || [];
    const s = students.find((x) => x.id === id) || students.find((x) => x.nom === nom && x.prenom === prenom);
    if (!s) { alert('Étudiant introuvable dans les données du parcours « ' + DATA.groups[gi].label + ' ».'); return; }

    const sem = s.sem || {};
    const info = Object.keys(s.info || {}).map((k) =>
      '<span>' + esc(k) + ' : <b>' + esc(s.info[k] || '—') + '</b></span>').join('');

    const badCodes = problemUeCodes(gi, s.id);
    const sIdx = students.indexOf(s);
    const recalculs = (Array.isArray(analysis.recalculs)) ? analysis.recalculs : [];
    const rc = recalculs[sIdx] || null;
    const rcUes = (rc && Array.isArray(rc.ues)) ? rc.ues : [];
    if (notesMode === 'recalc' && rcUes.length === 0) {
      rcUes = (analysis.ues || []).map(() => null);
    }

    const ueRows = (analysis.ues || []).map((ue, i) => {
      const u = (s.ues || [])[i];
      if (!u) return '';
      const prev = u.sessionPrecedente ? ' <span class="badge b-PREV">session préc.</span>' : '';
      const note = (u.note !== null && u.note !== undefined) ? fmt(u.note, 3) : badge(u.noteRaw);
      const name = (ue.name && ue.name.trim() !== '' && ue.name !== ue.code) ? ue.name : ue.code;
      const codeLine = (name !== ue.code) ? '<br><span class="muted mono">' + esc(ue.code) + '</span>' : '';
      const exams = (u.exams || []).map((ex) => {
        const v = examValue(ex);
        return '<span title="' + esc(ex.code) + '">' + esc(ex.name || ex.code || 'Épreuve') + ' : ' + v + '</span>';
      }).join('<br>');

      let rcNoteCell = '<td class="muted">—</td>';
      let rcStatutCell = '<td class="muted">—</td>';
      const r = (notesMode === 'recalc') ? (rcUes[i] || null) : null;
      if (r) {
        const moyNum = (r.moyenne !== null && r.moyenne !== undefined) ? Number(r.moyenne) : null;
        const moyPvNum = (u.note !== null && u.note !== undefined) ? Number(u.note) : null;
        const bothKnown = moyPvNum !== null && moyNum !== null && !isNaN(moyPvNum) && !isNaN(moyNum);
        const moyChanged = bothKnown ? Math.abs(moyPvNum - moyNum) > 0.0005 : false;
        const moy = (r.moyenne !== null && r.moyenne !== undefined) ? fmt(r.moyenne, 3) : (r.statut ? badge(r.statut) : '—');
        const moyPv = (u.note !== null && u.note !== undefined) ? fmt(u.note, 3) : (u.noteRaw ? String(u.noteRaw) : '—');
        const moyCls = bothKnown ? (moyChanged ? 'recalc-diff' : 'recalc-same') : '';
        rcNoteCell = '<td class="' + moyCls + '" title="Note UE dans le PV : ' + esc(moyPv) + '">' + moy + '</td>';
        let stat = r.statut ? badge(r.statut) : '—';
        if (r.juryDecision) stat += ' ' + badge(r.juryDecision);
        if (r.defaut) stat += ' <span class="muted">défaut</span>';
        const exDetail = (r.examens || []).filter(Boolean).map((ex) => {
          const coefTxt = (ex.coef_mcc !== null && ex.coef_mcc !== undefined)
            ? ' (' + esc(ex.type || '?') + '/' + fmt(ex.coef_mcc, 2).replace(/,00$/, '') + ')'
            : '';
          const val = (ex.note_recalc !== null && ex.note_recalc !== undefined) ? fmt(ex.note_recalc, 3) : badge(ex.statut_pv);
          const changed = ex.traitement && ex.traitement !== 'note';
          return '<span' + (changed ? ' class="exam-changed"' : '') +
            ' title="' + esc(traitLabel(ex.traitement)) + (ex.appariement_statut === 'suggere' ? ' — appariement suggéré, à valider' : '') + '">' +
            esc(ex.libelle || '?') + coefTxt + ' : ' + val + '</span>';
        }).join('<br>');
        rcStatutCell = '<td class="exams-cell">' + stat + (exDetail ? '<br>' + exDetail : '') + '</td>';
      }

      const bad = badCodes.has(ue.code);
      return '<tr' + (bad ? ' class="ue-problem"' : '') + '>' +
        '<td>' + esc(name) + prev + codeLine + '</td><td>' + note + '</td><td>' + badge(u.resultat) + '</td>' +
        rcNoteCell + rcStatutCell +
        '<td>' + ((u.credits !== null && u.credits !== undefined) ? fmt(u.credits) : '—') + '</td>' +
        '<td>' + (u.anSession ? esc(u.anSession) : '—') + '</td>' +
        '<td class="exams-cell">' + (exams || '<span class="muted">—</span>') + '</td></tr>';
    }).join('');

    const showRc = !!(rc) && notesMode === 'recalc';
    const rcHeader = showRc
      ? '<th title="Moyenne recalculée (infobulle : note PV)">Moy. recalc.</th><th>Statut / épreuves recalc.</th>'
      : '<th style="display:none"></th><th style="display:none"></th>';

    document.getElementById('modalContent').innerHTML =
      '<h2>' + esc(s.prenom) + ' ' + esc(s.nom) + ' ' + badge(sem.resultat) +
      (s.isRedoublant ? ' <span class="badge b-RED">Redoublant</span>' : '') + '</h2>' +
      '<div class="muted" style="margin:0 0 10px">Parcours : ' + nameColored(DATA.groups[gi].label, gi) + '</div>' +
      '<div class="student-info"><span>N°Etu : <b class="mono">' + esc(s.id) + '</b></span>' + info +
      '<span>Note sem. : <b>' + fmt(sem.note, 3) + '</b></span>' +
      ((sem.credits !== null && sem.credits !== undefined) ? '<span>Crédits : <b>' + fmt(sem.credits) + '</b></span>' : '') +
      '</div>' +
      '<div class="toggle notes-toggle">' + notesToggleHtml() + '</div>' +
      '<table class="student-table"><thead><tr><th>Matière</th><th>Note (PV)</th><th>Résultat</th>' +
      rcHeader + '<th>Crédits</th><th>An/Session</th><th>Épreuves</th></tr></thead><tbody>' + ueRows + '</tbody></table>' +
      '<p class="muted">Les éléments marqués « session préc. » ont été obtenus à une session antérieure.</p>';
    document.getElementById('modal').classList.remove('hidden');
    initNotesToggle(() => openStudent(gi, id, nom, prenom));
  }

  /* ---------- recherche étudiant ---------- */

  function initSearch() {
    const input = document.getElementById('studentSearch');
    const box = document.getElementById('searchResults');
    if (!input || !box) return;
    const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    function close() { box.classList.add('hidden'); box.innerHTML = ''; }
    function render() {
      if (!DATA) return;
      const q = norm(input.value.trim());
      if (!q) { close(); return; }
      const matches = [];
      for (let gi = 0; gi < DATA.groups.length && matches.length < 20; gi++) {
        for (const s of (DATA.groups[gi].analysis.students || [])) {
          if (norm(s.nom).includes(q) || norm(s.prenom).includes(q) || norm(s.id).includes(q)) {
            matches.push({ s, gi });
            if (matches.length >= 20) break;
          }
        }
      }
      if (!matches.length) {
        box.innerHTML = '<div class="empty">Aucun étudiant trouvé.</div>';
      } else {
        box.innerHTML = matches.map((m, i) =>
          '<div class="item" data-i="' + i + '"><span>' + esc(m.s.prenom) + ' ' + esc(m.s.nom) + ' — ' + esc(DATA.groups[m.gi].label) + '</span><span class="id">' + esc(m.s.id) + '</span></div>'
        ).join('');
        box.querySelectorAll('.item').forEach((el) => {
          el.addEventListener('click', () => {
            const m = matches[Number(el.dataset.i)];
            openStudent(m.gi, m.s.id, m.s.nom, m.s.prenom);
            input.value = '';
            close();
          });
        });
      }
      box.classList.remove('hidden');
    }
    input.addEventListener('input', render);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') close();
      if (e.key === 'Enter') { const first = box.querySelector('.item'); if (first) first.click(); }
    });
    document.addEventListener('click', (e) => { if (!e.target.closest('.search')) close(); });
  }

  /* ---------- réglages ---------- */

  function initThresholds() {
    const btn = document.getElementById('thresholdBtn');
    const modal = document.getElementById('thresholdModal');
    if (!btn || !modal) return;
    const fLow = document.getElementById('thAcqLow');
    const fHigh = document.getElementById('thAcqHigh');
    const fSigma = document.getElementById('thSigma');
    function fill() {
      fLow.value = THRESH.acqLow;
      fHigh.value = THRESH.acqHigh;
      fSigma.value = THRESH.sigma;
      const box = document.getElementById('thColors');
      if (box && DATA) {
        box.innerHTML = DATA.groups.map((g, i) =>
          '<div class="th-color-row"><span style="color:' + colorOf(i) + ';font-weight:600">' + esc(g.label) + '</span>' +
          '<input type="color" data-i="' + i + '" value="' + (COLORS[i] || PALETTE[i % PALETTE.length]) + '"></div>'
        ).join('');
      }
    }
    btn.addEventListener('click', () => { fill(); modal.classList.remove('hidden'); });
    document.getElementById('thresholdClose').addEventListener('click', () => modal.classList.add('hidden'));
    modal.addEventListener('click', (e) => { if (e.target === modal) modal.classList.add('hidden'); });
    document.getElementById('thApply').addEventListener('click', () => {
      const a = parseFloat(fLow.value), b = parseFloat(fHigh.value), s = parseFloat(fSigma.value);
      if (!isNaN(a) && a >= 0 && a <= 100) THRESH.acqLow = a;
      if (!isNaN(b) && b >= 0 && b <= 100) THRESH.acqHigh = b;
      if (!isNaN(s) && s >= 0) THRESH.sigma = s;
      try { sessionStorage.setItem('apoThresh', JSON.stringify(THRESH)); } catch (e) { /* ignoré */ }
      const colorInputs = document.querySelectorAll('#thColors input[type=color]');
      let colorsChanged = false;
      colorInputs.forEach((inp) => { COLORS[Number(inp.dataset.i)] = inp.value; colorsChanged = true; });
      if (colorsChanged) { try { sessionStorage.setItem('apoColors', JSON.stringify(COLORS)); } catch (e) { /* ignoré */ } }
      modal.classList.add('hidden');
      if (colorsChanged) { render(); } else { recolor(); }
    });
    document.getElementById('thReset').addEventListener('click', () => {
      THRESH = { acqLow: 40, acqHigh: 80, sigma: 3 };
      COLORS = PALETTE.slice();
      fill();
    });
    // Modale Légende (mêmes codes sur les deux pages).
    const legendBtn = document.getElementById('legendBtn');
    const legendModal = document.getElementById('legendModal');
    if (legendBtn && legendModal) {
      legendBtn.addEventListener('click', () => legendModal.classList.remove('hidden'));
      document.getElementById('legendClose').addEventListener('click', () => legendModal.classList.add('hidden'));
      legendModal.addEventListener('click', (e) => { if (e.target === legendModal) legendModal.classList.add('hidden'); });
    }
  }

  /* ---------- démarrage ---------- */

  function init() {
    if (!window.Chart) {
      document.getElementById('main').innerHTML =
        '<div class="warn" style="border-radius:10px;margin:0">⚠ <b>Chart.js introuvable</b> : placez <b>chart.umd.js</b> dans <b>public/assets/libs/</b>.</div>';
      return;
    }
    Chart.register(vlines);
    fetch('api/analyse.php?token=' + encodeURIComponent(TOKEN) + '&all=1')
      .then((r) => r.json())
      .then((j) => {
        if (!j.ok) throw new Error(j.error || 'Erreur inattendue du serveur.');
        DATA = j.data;
        _recalcAgg = null;
        render();
      })
      .catch((e) => {
        console.error('Erreur analyse :', e);
        document.getElementById('main').innerHTML =
          '<div class="warn" style="border-radius:10px;margin:0">⚠ ' + esc(e.message) +
          '<br><br><a class="btn" href="index.php">← Nouvelle analyse</a></div>';
      });
    initThresholds();
  }

  document.getElementById('modalClose').addEventListener('click', () => document.getElementById('modal').classList.add('hidden'));
  document.getElementById('modal').addEventListener('click', (e) => { if (e.target.id === 'modal') document.getElementById('modal').classList.add('hidden'); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') document.getElementById('modal').classList.add('hidden'); });

  init();
})();
