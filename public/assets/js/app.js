/* Analyse interactive des relevés APO — phase 1 (v5, recalcul MCC) */
(function () {
  'use strict';

  const TOKEN = window.APO_TOKEN;
  const GROUP = (window.APO_GROUP === undefined || window.APO_GROUP === null) ? null : Number(window.APO_GROUP);
  let DATA = null;
  let MULTI = null;
  let currentUe = 0;
  let ueMode = 'all';
  let semMode = 'all';
  let showOnlySuggestions = false;
  let manualAppariementsData = {};

  /* ---------- mode de notes : PV original ou recalcul (MCC) ---------- */

  const hasRecalcul = () => !!(DATA && Array.isArray(DATA.recalculs) && DATA.recalculs.length > 0);
  let notesMode = 'pv';
  try {
    const saved = sessionStorage.getItem('apoNotesMode');
    if (saved === 'recalc' || saved === 'pv') notesMode = saved;
  } catch (e) { /* ignoré */ }

  const charts = [];

  /* ---------- seuils de coloration (ACQ %, σ) ---------- */

  let THRESH = { acqLow: 40, acqHigh: 80, sigma: 3 };
  try {
    const saved = JSON.parse(sessionStorage.getItem('apoThresh') || 'null');
    if (saved && [saved.acqLow, saved.acqHigh, saved.sigma].every((x) => typeof x === 'number')) {
      THRESH = saved;
    }
  } catch (e) { /* ignoré */ }

  const acqCls = (p) => (p === null ? '' : p < THRESH.acqLow ? 'bad' : p > THRESH.acqHigh ? 'good' : '');
  const sigmaCls = (v) => (v !== null && v !== undefined && !isNaN(v) && v > THRESH.sigma) ? 'bad' : '';

  function recolor() {
    const num = (el) => {
      const m = String(el.textContent || '').match(/-?\d+(?:[.,]\d+)?/);
      return m ? parseFloat(m[0].replace(',', '.')) : NaN;
    };
    document.querySelectorAll('.acq-cell').forEach((el) => {
      const p = num(el);
      el.classList.remove('bad', 'good');
      const cls = acqCls(p);
      if (!isNaN(p) && cls) el.classList.add(cls);
    });
    document.querySelectorAll('.sigma-cell').forEach((el) => {
      const v = num(el);
      el.classList.remove('bad', 'good');
      const cls = sigmaCls(v);
      if (!isNaN(v) && cls) el.classList.add(cls);
    });
    const hint = document.getElementById('thHint');
    if (hint) {
      hint.innerHTML = 'ACQ &lt; ' + THRESH.acqLow + ' % en rouge, &gt; ' + THRESH.acqHigh +
        ' % en bleu · σ &gt; ' + THRESH.sigma +
        ' en rouge (modifiables via ⚙). Clic sur un en-tête : trier · clic sur une ligne : détail de la matière.';
    }
  }

  /* ---------- utilitaires ---------- */

  const esc = (s) => String(s === null || s === undefined ? '' : s)
    .replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const fmt = (v, d) => {
    if (v === null || v === undefined || isNaN(v)) return '—';
    return Number(v).toFixed(d === undefined ? 2 : d).replace('.', ',');
  };

  const sumObj = (o) => Object.values(o || {}).reduce((a, b) => a + Number(b || 0), 0);

  function examValue(ex) {
    if (ex.note !== null && ex.note !== undefined) return fmt(ex.note, 3);
    if (ex.raw) return badge(ex.raw);
    return '—';
  }

  function acqPct(ue) {
    const tot = sumObj(ue.repartition);
    const acq = (ue.repartition || {}).ACQ || 0;
    return tot ? Math.round(acq / tot * 100) : null;
  }

  function destroyAllCharts() {
    const seen = new Set();
    for (const c of charts) {
      if (!seen.has(c)) { seen.add(c); c.destroy(); }
    }
    charts.length = 0;
  }

  function badge(code) {
    if (!code) return '<span class="badge b-NA">—</span>';
    const JURY = ['DISPENSE', 'SUBSTITUTION', 'SUGGERE', 'JURY_VALIDE', 'VALIDE'];
    const up = String(code).toUpperCase();
    const known = ['ADM', 'ACQ', 'AJ', 'NACQ', 'DEF', 'DIS', 'ABJ', 'ABI'].concat(JURY);
    const cls = known.indexOf(up) !== -1 ? 'b-' + up : 'b-NA';
    return '<span class="badge ' + cls + '">' + esc(code) + '</span>';
  }

  function kpiCards(items) {
    return items.map((it) =>
      '<div class="card"><div class="t">' + it[0] + '</div>' +
      '<div class="v' + (it[3] ? ' ' + it[3] : '') + '">' + it[1] + '</div>' +
      (it[2] ? '<div class="s">' + it[2] + '</div>' : '') + '</div>'
    ).join('');
  }

  /* ---------- toggle PV original / notes recalculées ---------- */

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
        const bPv = box.querySelector('[data-role="pv"]');
        const bRecalc = box.querySelector('[data-role="recalc"]');
        bPv.classList.toggle('active', notesMode === 'pv');
        bRecalc.classList.toggle('active', notesMode === 'recalc');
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

  function recalculAt(index) {
    const R = (DATA && Array.isArray(DATA.recalculs)) ? DATA.recalculs : null;
    return (R && R[index]) || null;
  }

  /* ---------- agrégats KPIs depuis DATA.recalculs ---------- */

  function calcStats(arr) {
    const n = arr.length;
    if (!n) return { n: 0, mean: null, median: null, std: null, min: null, max: null };
    const sorted = arr.slice().sort((a, b) => a - b);
    const mean = arr.reduce((a, b) => a + b, 0) / n;
    const median = n % 2 ? sorted[(n - 1) / 2] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2;
    const variance = n > 1 ? arr.reduce((a, b) => a + (b - mean) * (b - mean), 0) / (n - 1) : 0;
    return { n: n, mean: mean, median: median, std: Math.sqrt(variance), min: sorted[0], max: sorted[n - 1] };
  }

  function hist20(arr) {
    const counts = new Array(20).fill(0);
    for (const v of arr) {
      const c = Math.min(19, Math.max(0, Math.floor(Number(v))));
      counts[c]++;
    }
    const labels = [...Array(20).keys()].map(String);
    return { labels: labels, counts: counts };
  }

  let _recalcAgg = null;
  function recalcAggregates() {
    if (!hasRecalcul()) return null;
    if (_recalcAgg) return _recalcAgg;
    const students = DATA.students || [];
    const all = [];
    const adm = [];
    const rep = { ADM: 0, AJ: 0, DEF: 0 };
    const ueStats = (DATA.ues || []).map(() => ({ vals: [], def: 0 }));
    for (let i = 0; i < students.length; i++) {
      const st = students[i];
      const rc = recalculAt(i);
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
      for (let k = 0; k < ueStats.length; k++) {
        const r = rcUes[k] || null;
        const up = (st.ues || [])[k] || {};
        if (r && r.statut === 'DEF') { ueStats[k].def++; continue; }
        if (r && r.moyenne !== null && r.moyenne !== undefined) {
          ueStats[k].vals.push(Number(r.moyenne));
        } else if (up.note !== null && up.note !== undefined) {
          ueStats[k].vals.push(Number(up.note));
        }
      }
    }
    const sAll = calcStats(all);
    const sAdm = calcStats(adm);
    _recalcAgg = {
      effectif: students.length,
      repartition: rep,
      semNote: {
        n: sAll.n, mean: sAll.mean, median: sAll.median, std: sAll.std,
        hist: hist20(all)
      },
      semNoteAdmis: { n: sAdm.n, mean: sAdm.mean, median: sAdm.median, std: sAdm.std },
      ues: ueStats.map((u) => {
        const st = calcStats(u.vals);
        return {
          vals: u.vals, def: u.def,
          stats: {
            effectif: u.vals.length + u.def, acquis: u.vals.filter((v) => v >= 10).length,
            def: u.def, mean: st.mean, median: st.median, std: st.std,
            max: st.max, min: st.min
          }
        };
      })
    };
    return _recalcAgg;
  }

  const TRAIT_LABELS = {
    abi_sc_zero: 'ABI sur SC → 0',
    abi_ac_def: 'ABI sur AC → DEF',
    note: 'Note conservée',
    abj_sc_retiree: 'ABJ sur SC → retirée',
    def: 'DEF'
  };
  const traitLabel = (t) => TRAIT_LABELS[t] || String(t || '').replace(/_/g, ' ');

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
          borderWidth: 1,
          barPercentage: 1,
          categoryPercentage: 1
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: { duration: 250 },
        scales: {
          x: {
            grid: { display: false },
            ticks: opts.mini ? { display: false } : { autoSkip: false, font: { size: 10 } },
            title: opts.mini
              ? { display: false }
              : { display: true, text: 'Note /20 — chaque barre couvre [n ; n+1[' }
          },
          y: {
            beginAtZero: true,
            ticks: { display: !opts.mini, precision: 0 },
            title: opts.mini ? { display: false } : { display: true, text: 'Effectif' }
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

  /* ---------- vue d'ensemble ---------- */

  function renderOverview() {
    try {
      renderOverviewInner();
    } catch (err) {
      const el = document.getElementById('main');
      if (el) {
        el.innerHTML = '<div class="warn" style="border-radius:10px;margin:0">⚠ <b>Erreur d\'affichage</b> : ' +
          esc(err && err.message ? err.message : String(err)) +
          '<br><span class="muted">' + esc(err && err.stack ? String(err.stack).split('\n').slice(0, 4).join(' | ') : '') +
          '</span></div>';
      }
      throw err;
    }
  }

  /* ---------- export des modifications jury (patch C) ----------
   * Parcourt les étudiants AVEC simulations (simuOverrides) et produit un
   * CSV (;) ouvrable dans Excel : une ligne par modification d'épreuve. */
  function exportSimulationsJury() {
    const etudiantsSimules = Object.keys(simuOverrides);
    if (etudiantsSimules.length === 0) {
      alert('Aucune simulation à exporter.');
      return;
    }
    const lignes = [];
    const csvCell = (v) => {
      const s = String(v === null || v === undefined ? '' : v);
      return /[;"\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    const fmt3 = (v) => (v !== null && v !== undefined && !isNaN(Number(v)))
      ? fmt(v, 3).replace(',', '.')
      : '';
    // Note d'épreuve « avant » : la mention d'origine (ABI/ABJ) prime sur la
    // note recalculée serveur — un ABI sur SC affiche « ABI » (note PV) et
    // non le 0 calculé par la règle.
    const avantEpreuve = (exServer) => {
      if (!exServer) return '';
      const st = String(exServer.statut_pv || '').toUpperCase();
      if (st === 'ABI' || st === 'ABJ') return st;
      if (exServer.note_recalc !== null && exServer.note_recalc !== undefined) {
        return fmt3(exServer.note_recalc);
      }
      return '';
    };
    for (const idxStr of etudiantsSimules) {
      const i = Number(idxStr);
      const s = (DATA.students || [])[i];
      if (!s) continue;
      const sim = simulateStudent(i);
      if (!sim) continue;
      const rcStu = (DATA.recalculs || [])[i] || null;
      const rcUes = (rcStu && Array.isArray(rcStu.ues)) ? rcStu.ues : [];
      // Semestre serveur (avant simulation).
      const semAvant = rcStu && rcStu.semestre ? rcStu.semestre : null;
      const semMoyAvant = semAvant && semAvant.moyenne !== null && semAvant.moyenne !== undefined
        ? semAvant.moyenne : null;
      const semStatutAvant = semAvant ? (semAvant.statut === 'report' ? 'AJ' : (semAvant.statut || '')) : '';
      // Semestre simulé (après simulation).
      const semApres = sim.semestre || null;
      const semMoyApres = semApres && semApres.moyenne !== null && semApres.moyenne !== undefined
        ? semApres.moyenne : null;
      const semStatutApres = semApres ? (semApres.statut === 'report' ? 'AJ' : (semApres.statut || '')) : '';
      for (const [ueIdxStr, ov] of Object.entries(simuOverrides[i] || {})) {
        const k = Number(ueIdxStr);
        const r = rcUes[k] || null;
        const su = (sim.ues[k] && sim.ues[k].simulee) ? sim.ues[k] : null;
        const ueCode = ((DATA.ues || [])[k] || {}).code || '';
        const ueName = ((DATA.ues || [])[k] || {}).name || '';
        const moyAvant = r && r.moyenne !== null && r.moyenne !== undefined ? r.moyenne : null;
        const moyApres = su ? su.moyenne : null;
        const statAvant = r ? (r.statut === 'report' ? 'NACQ' : (r.statut || '')) : '';
        const statApres = su ? (su.statut === 'report' ? 'NACQ' : (su.statut || '')) : '';
        // Modifications d'épreuves (note ou mention).
        if (ov.examens) {
          for (const [exIdxStr, patch] of Object.entries(ov.examens)) {
            const j = Number(exIdxStr);
            const exServer = r && Array.isArray(r.examens) ? r.examens[j] : null;
            const libelle = exServer ? (exServer.libelle || '') : '';
            if (patch.note !== undefined && patch.note !== null && patch.note !== '') {
              lignes.push([s.id, s.nom, s.prenom, ueCode + ' — ' + ueName, libelle,
                'Note saisie', avantEpreuve(exServer), fmt3(patch.note),
              fmt3(moyAvant), fmt3(moyApres), statAvant, statApres,
              fmt3(semMoyAvant), fmt3(semMoyApres), semStatutAvant, semStatutApres]);
            } else if (patch.mention) {
              lignes.push([s.id, s.nom, s.prenom, ueCode + ' — ' + ueName, libelle,
                'Mention', avantEpreuve(exServer), String(patch.mention).toUpperCase(),
              fmt3(moyAvant), fmt3(moyApres), statAvant, statApres,
              fmt3(semMoyAvant), fmt3(semMoyApres), semStatutAvant, semStatutApres]);
            }
          }
        }
        // Modification « valider UE » : la note d'origine est récupérée
        // depuis les épreuves serveur (l'épreuve relevée porte le même
        // libellé) — plus de case « Valeur avant » vide.
        if (su && Array.isArray(su.modifiees)) {
          for (const mod of su.modifiees) {
            if (mod.action !== 'validerUe') continue;
            let avantNote = '';
            if (r && Array.isArray(r.examens)) {
              for (const ex of r.examens) {
                if (ex.libelle === mod.libelle &&
                  ex.note_recalc !== null && ex.note_recalc !== undefined) {
                  avantNote = fmt3(ex.note_recalc);
                  break;
                }
              }
            }
            lignes.push([s.id, s.nom, s.prenom, ueCode + ' — ' + ueName, mod.libelle || '',
              'Note (relevé pour valider UE)', avantNote, fmt3(mod.valeur),
            fmt3(moyAvant), fmt3(moyApres), statAvant, statApres,
            fmt3(semMoyAvant), fmt3(semMoyApres), semStatutAvant, semStatutApres]);
          }
        }
      }
    }
    if (lignes.length === 0) {
      alert('Aucune modification à exporter.');
      return;
    }
    const entete = ['N°Etu', 'Nom', 'Prénom', 'UE', 'Épreuve', 'Action',
      'Note avant', 'Note après', 'Moy. UE avant', 'Moy. UE après',
      'Statut UE avant', 'Statut UE après',
      'Moy. semestre avant', 'Moy. semestre après',
      'Statut semestre avant', 'Statut semestre après'];
    const csv = '\uFEFF' + [entete].concat(lignes)
      .map((l) => l.map(csvCell).join(';')).join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'modifications_jury_' +
      (DATA.meta.fileNameParsed && DATA.meta.fileNameParsed.parcours
        ? DATA.meta.fileNameParsed.parcours : 'parcours') +
      '_' + new Date().toISOString().split('T')[0] + '.csv';
    a.click();
    URL.revokeObjectURL(url);
  }
  window.exportSimulationsJury = exportSimulationsJury;

  function renderOverviewInner() {
    destroyAllCharts();
    const m = DATA.meta;
    const R = DATA.redoublants;

    document.getElementById('fileTitle').textContent = m.fileName || 'Analyse';
    const bits = [];
    if (m.fileNameParsed) {
      bits.push(m.fileNameParsed.niveau + ' · ' + m.fileNameParsed.parcours +
        (m.fileNameParsed.semestre ? ' · ' + m.fileNameParsed.semestre : ''));
    }
    if (m.objetParsed) {
      if (m.objetParsed.annee) bits.push('Année ' + m.objetParsed.annee);
      if (m.objetParsed.session) bits.push('Session ' + m.objetParsed.session);
    }
    bits.push('Effectif ' + m.effectif);
    bits.push(m.nbUe + ' UE');
    document.getElementById('fileMeta').textContent = bits.join('  ·  ');
    document.getElementById('exportStats').href = 'api/export_stats.php?token=' + encodeURIComponent(TOKEN);

    // Bouton « Exporter les modifications jury » (uniquement si des
    // simulations existent — patch C).
    const simuExportBtn = document.getElementById('exportSimuJury');
    if (simuExportBtn) {
      simuExportBtn.style.display = (Object.keys(simuOverrides).length > 0) ? '' : 'none';
      simuExportBtn.addEventListener('click', (e) => {
        e.preventDefault();
        exportSimulationsJury();
      });
    }

    document.getElementById('warnings').innerHTML = (DATA.warnings || [])
      .map((x) => '<div class="warn">⚠ ' + esc(x) + '</div>').join('');

    const main = document.getElementById('main');
    const backLink = MULTI ? ('<a class="back" href="global.php?token=' + encodeURIComponent(TOKEN) + '">' +
      '← Retour à la vue globale (' + esc(MULTI.groupLabel) + ')</a>') : '';
    main.innerHTML =
      backLink +
      '<section class="section-collapsible"><div class="section-head"><h2 style="margin:0">Source des notes</h2>' + notesToggleHtml() +
      '<button class="btn small ghost section-toggle" data-target="source-notes">Masquer</button></div>' +
      '<div id="source-notes-content">' +
      (hasRecalcul()
        ? '<p class="muted" id="notesModeHint"></p>'
        : '<p class="muted">Recalcul MCC : aucune donnée de recalcul disponible pour cette analyse.</p>') +
      '</div>' +
      '</section>' +
      overviewKpisHtml() +
      appariementsValidationHtml() +
      '<section class="section-collapsible"><div class="section-head"><h2 style="margin:0">Distribution des notes du semestre</h2>' +
      '<div class="toggle">' +
      '<button id="semAll" class="active">Tous les étudiants</button>' +
      '<button id="semAdmis">Admis uniquement</button>' +
      ((R && R.matched > 0) ? '<button id="semRed">Redoublants</button>' : '') +
      '</div>' +
      '<button class="btn small ghost section-toggle" data-target="semestre-dist">Masquer</button></div>' +
      '<div id="semestre-dist-content">' +
      '<div class="chart-box tall"><canvas id="semCanvas"></canvas></div>' +
      '</div>' +
      '</section>' +
      ueStatsTableHtml() +
      '<section class="section-collapsible"><div class="section-head"><h2 style="margin:0">Matières (UE) — cliquer sur une carte pour le détail</h2>' +
      '<button class="btn small ghost section-toggle" data-target="ues-grid">Masquer</button></div>' +
      '<div id="ues-grid-content">' +
      '<div class="ue-grid">' + DATA.ues.map((ue, i) => ueCardHtml(ue, i)).join('') + '</div>' +
      '</div>' +
      '</section>' +
      redoublantsHtml() +
      semBorderlineHtml() +
      borderlineHtml() +
      absencesHtml() +
      examAbsencesHtml() +
      anomaliesHtml() +
      '<div class="footer">Analyse générée le ' + esc(m.generatedAt || '') +
      ' · données conservées 24 h · token ' + esc(TOKEN.slice(0, 8)) + '…</div>';

    drawSemester();

    const aggMini = (notesMode === 'recalc') ? recalcAggregates() : null;
    main.querySelectorAll('canvas[data-mini]').forEach((cv) => {
      const idxMini = Number(cv.dataset.mini);
      let dMini = DATA.ues[idxMini].hist;
      if (aggMini && aggMini.ues[idxMini]) {
        dMini = hist20(aggMini.ues[idxMini].vals);
      }
      hist(cv, dMini, { mini: true });
    });

    main.querySelectorAll('.ue-card').forEach((card) => {
      card.addEventListener('click', () => renderUeDetail(Number(card.dataset.ue)));
    });

    const semAll = document.getElementById('semAll');
    const semAdmis = document.getElementById('semAdmis');
    const semRed = document.getElementById('semRed');
    semAll.addEventListener('click', () => { semMode = 'all'; semAll.classList.add('active'); semAdmis.classList.remove('active'); if (semRed) semRed.classList.remove('active'); drawSemester(); });
    semAdmis.addEventListener('click', () => { semMode = 'admis'; semAdmis.classList.add('active'); semAll.classList.remove('active'); if (semRed) semRed.classList.remove('active'); drawSemester(); });
    if (semRed) {
      semRed.addEventListener('click', () => { semMode = 'red'; semRed.classList.add('active'); semAll.classList.remove('active'); semAdmis.classList.remove('active'); drawSemester(); });
    }

    initNotesToggle(() => { renderOverview(); });
    updateNotesModeHint();

    bindTableSort(document.getElementById('ueStatsTable'));
    document.querySelectorAll('#ueStatsTable tbody tr').forEach((tr) => {
      tr.addEventListener('click', () => renderUeDetail(Number(tr.dataset.i)));
    });
    bindTableSort(document.querySelector('.redou-table'));
    document.querySelectorAll('.redou-table tbody tr').forEach((tr) => {
      tr.addEventListener('click', () => renderUeDetail(Number(tr.dataset.i)));
    });
    bindStudentLinks();

    initSectionToggles();

    const filterSuggestions = document.getElementById('filterSuggestions');
    if (filterSuggestions) {
      filterSuggestions.addEventListener('change', (e) => {
        showOnlySuggestions = e.target.checked;
        renderOverview();
      });
    }

    const validerTousBtn = document.getElementById('validerTousSuggere');
    if (validerTousBtn) {
      validerTousBtn.addEventListener('click', () => {
        // Valide en une fois toutes les épreuves au statut 'suggere'.
        // CORRECTION : on parcourt TOUS les étudiants (pas seulement le
        // premier) pour couvrir toutes les UE — y compris les optionnelles
        // (Anglais OU Allemand) portées par d'autres étudiants.
        const students = DATA.students || [];
        const rcAll = (DATA.recalculs && Array.isArray(DATA.recalculs)) ? DATA.recalculs : [];
        for (let j = 0; j < (DATA.ues || []).length; j++) {
          const ue = DATA.ues[j];
          if (!ue) continue;
          // Pour chaque UE, on prend le premier étudiant qui l'a réellement.
          let uEtu = null;
          let rUe = null;
          for (let s = 0; s < students.length; s++) {
            const u = (students[s].ues || [])[j];
            if (!u) continue;
            const rc = (rcAll[s] && Array.isArray(rcAll[s].ues)) ? rcAll[s].ues[j] : null;
            const hasNotes = (u.exams || []).some((ex) => String(ex.raw ?? '').trim() !== '');
            if (hasNotes || rc !== null) { uEtu = u; rUe = rc; break; }
          }
          if (!uEtu || !rUe || !rUe.examens) continue;
          const examsPv = uEtu.exams || [];
          rUe.examens.forEach((exRc, k) => {
            const exPv = examsPv[k] || {};
            const libelle = exPv.name || exPv.code || '—';
            const key = getAppariementKey(ue.code, libelle);
            const statutOriginal = exRc.appariement_statut || 'echec';
            const statut = getAppariementStatut(ue.code, libelle, statutOriginal);
            if (statutOriginal === 'suggere' && statut !== 'valide') {
              appariementsCorrections[key] = {
                ...appariementsCorrections[key],
                statut: 'valide'
              };
            }
          });
        }
        renderOverview();
      });
    }

    const exportBtn = document.getElementById('exportReferentiel');
    if (exportBtn) {
      exportBtn.addEventListener('click', (e) => {
        e.preventDefault();
        exportReferentiel();
      });
    }

    const exportFinalBtn = document.getElementById('exportAppariementsFinal');
    if (exportFinalBtn) {
      exportFinalBtn.addEventListener('click', (e) => {
        e.preventDefault();
        exportReferentielAvecCorrections();
      });
    }

    const saveManualBtn = document.getElementById('saveManualInputs');
    if (saveManualBtn) {
      saveManualBtn.addEventListener('click', () => {
        // Capturer toutes les valeurs des champs manuels
        document.querySelectorAll('.manual-correction-input, input[id$="-libelle"]').forEach(input => {
          const key = input.dataset?.key || input.id?.replace('corr-', '').replace('-libelle', '').replace(/-/g, '|');
          if (!key) return;

          if (!appariementsCorrections[key]) {
            appariementsCorrections[key] = {};
          }

          if (input.id && input.id.endsWith('-libelle')) {
            appariementsCorrections[key].libelleMcc = input.value.trim();
          } else if (input.tagName === 'SELECT') {
            appariementsCorrections[key].type = input.value;
          } else if (input.type === 'number') {
            const coef = parseFloat(input.value);
            if (!isNaN(coef)) {
              appariementsCorrections[key].coef = coef;
            }
          }

          appariementsCorrections[key].statut = 'manuel';
        });

        alert('Saisies enregistrées. Vous pouvez maintenant exporter.');
        renderOverview();
      });
    }

    // Event listeners pour la saisie manuelle des appariements
    document.querySelectorAll('.manual-correction-input').forEach(input => {
      input.addEventListener('blur', (e) => {
        const key = e.target.dataset.key;
        if (!key) return;
        const [ueCode, exPvLibelle] = key.split('|');
        enregistrerCorrectionManuelle(ueCode, exPvLibelle);
      });
    });
  }

  function updateNotesModeHint() {
    const hint = document.getElementById('notesModeHint');
    if (!hint) return;
    hint.textContent = notesMode === 'recalc'
      ? 'Les statistiques ci-dessous utilisent les notes recalculées (règles ABI/ABJ/DIS + décisions jury issues du MCC). Comparez avec le PV original via la bascule.'
      : 'Les statistiques ci-dessous utilisent les notes du PV provisoire tels que publiés.';
  }

  function overviewKpisHtml() {
    const agg = (notesMode === 'recalc') ? recalcAggregates() : null;
    const k = agg || DATA.kpis;
    const R = DATA.redoublants || null;
    const rep = k.repartition || {};
    const pct = (n) => k.effectif ? (n / k.effectif * 100).toFixed(1).replace('.', ',') + ' %' : '—';
    const items = [
      ['Effectif', k.effectif, 'étudiants'],
    ];
    if (R) {
      items.push(['Redoublants', R.matched, R.requested !== R.matched
        ? 'sur ' + R.requested + ' identifiant(s) fourni(s)'
        : 'tous identifiés']);
    }
    items.push(
      ['ADM', rep.ADM || 0, pct(rep.ADM || 0)],
      ['AJ', rep.AJ || 0, pct(rep.AJ || 0)],
      ['DEF', rep.DEF || 0, pct(rep.DEF || 0)],
      ['Moyenne sem.', fmt(k.semNote.mean), 'n = ' + (k.semNote.n || 0)],
      ['Médiane sem.', fmt(k.semNote.median)],
      ['Écart-type sem.', fmt(k.semNote.std)],
      ['Moyenne (admis)', fmt(k.semNoteAdmis.mean), 'n = ' + (k.semNoteAdmis.n || 0)]
    );
    return '<section><div class="kpis-row">' + kpiCards(items) + '</div></section>';
  }

  /* ---------- NOUVEAU : validation des appariements ---------- */

  let appariementsCorrections = {};

  function getAppariementKey(ueCode, exPvLibelle) {
    return ueCode + '|' + exPvLibelle;
  }

  function getAppariementStatut(ueCode, exPvLibelle, statutOriginal) {
    const key = getAppariementKey(ueCode, exPvLibelle);
    const correction = appariementsCorrections[key];
    return correction ? correction.statut : statutOriginal;
  }

  function validerAppariement(ueCode, exPvLibelle) {
    const key = getAppariementKey(ueCode, exPvLibelle);
    appariementsCorrections[key] = {
      ...appariementsCorrections[key],
      statut: 'valide'
    };
    renderOverview();
  }

  function corrigerAppariement(ueCode, exPvLibelle) {
    const key = getAppariementKey(ueCode, exPvLibelle);
    const correction = appariementsCorrections[key] || {};

    const modal = document.createElement('div');
    modal.className = 'modal';
    modal.innerHTML = `
<div class="modal-box small">
<button class="modal-close" onclick="this.parentElement.parentElement.remove()">×</button>
<h2>Corriger l'appariement</h2>
<p><b>UE :</b> ${esc(ueCode)}</p>
<p><b>Épreuve PV :</b> ${esc(exPvLibelle)}</p>
<div class="th-fields">
<label>Libellé MCC : <input type="text" id="corrLibelle" value="${esc(correction.libelleMcc || '')}"></label>
<label>Type : 
<select id="corrType">
<option value="AC"${correction.type === 'AC' ? ' selected' : ''}>AC</option>
<option value="SC"${correction.type === 'SC' ? ' selected' : ''}>SC</option>
</select>
</label>
<label>Coefficient : <input type="number" id="corrCoef" step="0.25" min="0" value="${correction.coef || ''}"></label>
</div>
<div class="actions" style="margin-top:16px">
<button class="btn" id="corrApply">Appliquer</button>
<button class="btn ghost" onclick="this.parentElement.parentElement.parentElement.remove()">Annuler</button>
</div>
</div>
`;
    document.body.appendChild(modal);

    document.getElementById('corrApply').addEventListener('click', () => {
      const libelle = document.getElementById('corrLibelle').value.trim();
      const type = document.getElementById('corrType').value;
      const coef = parseFloat(document.getElementById('corrCoef').value);

      appariementsCorrections[key] = {
        libelleMcc: libelle,
        type: type,
        coef: coef,
        statut: 'valide'
      };

      modal.remove();
      renderOverview();
    });
  }

  function appariementsValidationHtml() {
    const students = DATA.students || [];
    if (students.length === 0) return '';

    const uesPv = DATA.ues || [];
    const rcAll = (DATA.recalculs && Array.isArray(DATA.recalculs)) ? DATA.recalculs : [];
    const ueGroupsData = [];

    for (let j = 0; j < uesPv.length; j++) {
      const ue = uesPv[j];
      let found = null;
      for (let i = 0; i < students.length; i++) {
        const uEtu = (students[i].ues || [])[j];
        if (!uEtu) continue;
        const rc = (rcAll[i] && Array.isArray(rcAll[i].ues)) ? rcAll[i].ues[j] : null;
        const hasNotes = (uEtu.exams || []).some((ex) => String(ex.raw ?? '').trim() !== '');
        if (hasNotes || rc !== null) { found = { i: i, uEtu: uEtu, rc: rc }; break; }
      }
      ueGroupsData.push({ ue: ue, found: found });
    }

    const ueGroups = [];
    let totalAuto = 0;
    let totalSuggere = 0;
    let totalEchec = 0;
    let totalValide = 0;
    let totalNonAppariee = 0;
    let totalSansRecalcul = 0;

    for (const item of ueGroupsData) {
      const ue = item.ue;
      const uEtu = item.found ? item.found.uEtu : null;
      const rUe = item.found ? item.found.rc : null;
      if (!ue || !uEtu) continue;

      // Si pas de recalcul disponible (pas de MCC/référentiel), mode manuel
      if (!rUe || !rUe.examens) {
        totalSansRecalcul++;
        const examsPv = uEtu.exams || [];
        const ueGroup = {
          code: ue.code,
          name: ue.name || ue.code,
          sansRecalcul: true,
          modeManuel: true,
          modeAppariement: '',
          exams: []
        };

        // Créer une entrée pour chaque épreuve du PV
        for (let k = 0; k < examsPv.length; k++) {
          const exPv = examsPv[k] || {};
          const libelle = exPv.name || exPv.code || '—';
          const key = getAppariementKey(ue.code, libelle);
          const correction = appariementsCorrections[key];

          ueGroup.exams.push({
            exPvLibelle: libelle,
            exRcLibelle: correction?.libelleMcc || '—',
            type: correction?.type || '',
            coef: correction?.coef !== undefined ? correction.coef : null,
            statut: correction?.statut || 'manuel',
            statutOriginal: 'manuel',
            estCorrige: !!correction,
            modeManuel: true
          });
        }

        if (ueGroup.exams.length > 0) {
          ueGroups.push(ueGroup);
        }
        continue;
      }

      // Code existant pour le mode MCC/référentiel...
      if (rUe.appariement && rUe.appariement.statut === 'non_appariee') {
        // UE non appariée : traitée comme un groupe MANUAL — les épreuves
        // du PV restent éditables (type / coef via manualAppariementsData),
        // et le référentiel exporté les couvrira comme les autres UE manuelles.
        totalNonAppariee++;
        const examsPvNA = uEtu.exams || [];
        const ueGroupNA = {
          code: ue.code,
          name: ue.name || ue.code,
          nonAppariee: true,
          modeManuel: true,
          diagnostics: rUe.appariement.diagnostics || [],
          exams: []
        };
        for (let k = 0; k < examsPvNA.length; k++) {
          const exPvNA = examsPvNA[k] || {};
          const libelleNA = exPvNA.name || exPvNA.code || '—';
          ueGroupNA.exams.push({
            exPvLibelle: libelleNA,
            exRcLibelle: '—',
            type: '',
            coef: null,
            statut: 'manuel',
            statutOriginal: 'non_appariee',
            estCorrige: false,
            modeManuel: true
          });
        }
        ueGroups.push(ueGroupNA);
        continue;
      }

      if (!rUe.examens) continue;
      const examsPv = uEtu.exams || [];
      const examsRc = rUe.examens;
      // Mode d'appariement UE (code vs intitulé) : clé posée par
      // RecalculPipeline sur chaque UE recalculée.
      const modeAppariement = (rUe.mode_appariement === 'code' || rUe.mode_appariement === 'intitule')
        ? rUe.mode_appariement
        : '';
      const ueGroup = {
        code: ue.code,
        name: ue.name || ue.code,
        nonAppariee: false,
        modeAppariement: modeAppariement,
        exams: []
      };

      for (let k = 0; k < examsRc.length; k++) {
        const exRc = examsRc[k];
        const exPv = examsPv[k] || {};
        const statutOriginal = exRc.appariement_statut || 'echec';
        const statut = getAppariementStatut(ue.code, exPv.name || exPv.code || '—', statutOriginal);
        // Le compteur suit le statut EFFECTIF (corrections locales incluses) :
        // une épreuve validée localement compte dans « validés », plus dans
        // « suggérés » (avant, seul le statut serveur était compté — d'où le
        // décompte figé en tête de tuile).
        if (statut === 'auto') totalAuto++;
        else if (statut === 'suggere') totalSuggere++;
        else if (statut === 'echec') totalEchec++;
        else if (statut === 'valide') totalValide++;
        const key = getAppariementKey(ue.code, exPv.name || exPv.code || '—');
        const correction = appariementsCorrections[key];
        ueGroup.exams.push({
          exPvLibelle: exPv.name || exPv.code || '—',
          exRcLibelle: correction?.libelleMcc || exRc.libelle || '—',
          type: correction?.type || exRc.type || '—',
          coef: correction?.coef !== undefined ? correction.coef : (exRc.coef_mcc !== null && exRc.coef_mcc !== undefined ? exRc.coef_mcc : null),
          statut: statut,
          statutOriginal: statutOriginal,
          estCorrige: !!correction
        });
      }

      if (showOnlySuggestions) {
        const hasSuggere = ueGroup.exams.some((e) => e.statutOriginal === 'suggere');
        if (!hasSuggere) continue;
      }
      ueGroups.push(ueGroup);
    }

    if (ueGroups.length === 0) {
      return '<section class="section-collapsible"><div class="section-head"><h2 style="margin:0">Validation des appariements</h2></div>' +
        '<div id="appariements-content"><p class="muted">Aucun appariement à valider ou filtré.</p></div></section>';
    }

    // Vérifier que TOUTES les UE ont des appariements complets (pas juste valides)
    const toutesUesCompletes = ueGroups.every((g) => {
      if (g.modeManuel) {
        // En mode manuel, vérifier dans manualAppariementsData
        const ueManualData = manualAppariementsData[g.code];
        if (!ueManualData) return false;
        return g.exams.every((e) => {
          const exData = ueManualData[e.exPvLibelle];
          return exData && exData.type && exData.coef !== undefined;
        });
      }
      // En mode MCC, vérifier que toutes les épreuves sont validées ou auto
      return g.exams.every((e) => e.statut === 'valide' || e.statut === 'auto');
    });
    // Une UE non appariée mais rendue en mode manuel (patch 10) est
    // « couverte » dès que toutes ses épreuves ont type + coef : sa
    // complétude est déjà évaluée par toutesUesCompletes. totalNonAppariee
    // ne doit donc compter que les UE non appariées NON éditables (filet).
    const nonApparieesNonEditees = ueGroups.filter((g) => g.nonAppariee && !g.modeManuel).length;
    const tousValides = nonApparieesNonEditees === 0 && toutesUesCompletes;

    const groupsHtml = ueGroups.map((g) => {
      if (g.nonAppariee && !g.modeManuel) {
        // Cas théorique plus jamais atteint depuis le patch 10 (les UE non
        // appariées sont rendues en mode manuel ci-dessous) — gardé en filet.
        return '<div style="margin:16px 0"><h4>' + esc(g.code) + ' — ' + esc(g.name) +
          ' <span class="badge b-NA">non appariée</span></h4>' +
          '<p class="muted">' + (g.diagnostics.length
            ? esc(g.diagnostics.join(' · '))
            : 'UE absente du référentiel / du MCC — parcours non couvert.') + '</p></div>';
      }
      if (g.nonAppariee && g.modeManuel) {
        // UE non appariée mais éditable : mêmes champs que le mode manuel,
        // avec le diagnostic en préavis.
        const examsHtmlNA = g.exams.map((e) => {
          const manualData = manualAppariementsData[g.code]?.[e.exPvLibelle] || {};
          const inputKey = getAppariementKey(g.code, e.exPvLibelle).replace(/[^a-zA-Z0-9]/g, '-');
          return '<tr><td>' + esc(e.exPvLibelle) + '</td>' +
            '<td><input type="text" id="corr-' + inputKey + '-libelle" style="width:100%;padding:4px" ' +
            'oninput="updateManualData(\'' + esc(g.code) + '\', \'' + esc(e.exPvLibelle) + '\', \'libelleMcc\', this.value)" ' +
            'value="' + esc(manualData.libelleMcc || '') + '" placeholder="Libellé MCC (optionnel)"></td>' +
            '<td><select id="corr-' + inputKey + '-type" style="padding:4px;color:' +
            (manualData.type === 'SC' ? '#2563eb' : manualData.type === 'AC' ? '#dc2626' : '#1c2430') + ';font-weight:700" ' +
            'onchange="updateManualData(\'' + esc(g.code) + '\', \'' + esc(e.exPvLibelle) + '\', \'type\', this.value)"><option value="">—</option>' +
            '<option value="AC"' + (manualData.type === 'AC' ? ' selected' : '') + '>AC</option>' +
            '<option value="SC"' + (manualData.type === 'SC' ? ' selected' : '') + '>SC</option></select></td>' +
            '<td><input type="number" id="corr-' + inputKey + '-coef" step="0.01" min="0" style="width:80px;padding:4px" ' +
            'oninput="updateManualData(\'' + esc(g.code) + '\', \'' + esc(e.exPvLibelle) + '\', \'coef\', this.value)" ' +
            'value="' + (manualData.coef !== undefined ? manualData.coef : '') + '" placeholder="0.00"></td></tr>';
        }).join('');
        return '<div style="margin:16px 0"><h4>' + esc(g.code) + ' — ' + esc(g.name) +
          ' <span class="badge b-NA">non appariée</span> <span class="badge b-SUGGERE">saisie manuelle</span></h4>' +
          (g.diagnostics.length ? '<p class="muted">' + esc(g.diagnostics.join(' · ')) + '</p>' : '') +
          '<table class="data-table"><thead><tr><th>Épreuve PV</th><th>Libellé MCC</th><th>Type</th><th>Coef</th></tr></thead><tbody>' +
          examsHtmlNA + '</tbody></table></div>';
      }

      // Mode manuel : afficher des champs de saisie
      if (g.modeManuel) {
        const examsHtml = g.exams.map((e, idx) => {
          const key = getAppariementKey(g.code, e.exPvLibelle);
          const manualData = manualAppariementsData[g.code]?.[e.exPvLibelle] || {};
          const correction = { ...appariementsCorrections[key], ...manualData };
          const inputKey = key.replace(/[^a-zA-Z0-9]/g, '-');
          return '<tr><td>' + esc(e.exPvLibelle) + '</td>' +
            '<td><input type="text" id="corr-' + inputKey + '-libelle" style="width:100%;padding:4px" ' +
            'oninput="updateManualData(\'' + esc(g.code) + '\', \'' + esc(e.exPvLibelle) + '\', \'libelleMcc\', this.value)" ' +
            'value="' + esc(correction.libelleMcc || '') + '" placeholder="Libellé MCC (optionnel)"></td>' +
            '<td><select id="corr-' + inputKey + '-type" style="padding:4px;color:' +
            (correction.type === 'SC' ? '#2563eb' : correction.type === 'AC' ? '#dc2626' : '#1c2430') + ';font-weight:700" ' +
            'onchange="updateManualData(\'' + esc(g.code) + '\', \'' + esc(e.exPvLibelle) + '\', \'type\', this.value)"><option value="">—</option>' +
            '<option value="AC"' + (correction.type === 'AC' ? ' selected' : '') + '>AC</option>' +
            '<option value="SC"' + (correction.type === 'SC' ? ' selected' : '') + '>SC</option></select></td>' +
            '<td><input type="number" id="corr-' + inputKey + '-coef" step="0.01" min="0" style="width:80px;padding:4px" ' +
            'oninput="updateManualData(\'' + esc(g.code) + '\', \'' + esc(e.exPvLibelle) + '\', \'coef\', this.value)" ' +
            'value="' + (correction.coef !== undefined ? correction.coef : '') + '" placeholder="0.00"></td></tr>';
        }).join('');

        return '<div style="margin:16px 0"><h4>' + esc(g.code) + ' — ' + esc(g.name) + ' <span class="badge b-SUGGERE">mode manuel</span></h4>' +
          '<table class="data-table"><thead><tr><th>Épreuve PV</th><th>Libellé MCC</th><th>Type</th><th>Coef</th></tr></thead><tbody>' +
          examsHtml + '</tbody></table></div>';
      }

      if (g.sansRecalcul) {
        return '<div style="margin:16px 0"><h4>' + esc(g.code) + ' — ' + esc(g.name) +
          ' <span class="badge b-NA">non recalculée</span></h4>' +
          '<p class="muted">' + esc(g.motif || 'Aucune donnée de recalcul disponible.') + '</p></div>';
      }

      // Mode existant avec recalcul
      const examsHtml = g.exams.map((e) => {
        const badgeCls = e.statut === 'valide' || e.statut === 'auto' ? 'b-VALIDE' :
          e.statut === 'suggere' ? 'b-SUGGERE' : 'b-NA';
        const badgeLabel = e.statut === 'valide' ? 'validé' :
          e.statut === 'auto' ? 'auto' :
            e.statut === 'suggere' ? 'suggéré' : 'échec';
        const typeColorApp = e.type === 'SC' ? '#2563eb' : e.type === 'AC' ? '#dc2626' : '';
        return '<tr><td>' + esc(e.exPvLibelle) + '</td>' +
          '<td>' + esc(e.exRcLibelle) + '</td>' +
          '<td>' + (typeColorApp ? '<span style="color:' + typeColorApp + ';font-weight:700">' + esc(e.type) + '</span>' : esc(e.type)) + '</td>' +
          '<td>' + (e.coef !== null ? fmt(e.coef, 2) : '—') + '</td>' +
          '<td><span class="badge ' + badgeCls + '">' + badgeLabel + '</span>' +
          (e.estCorrige ? ' (corrigé)' : '') + '</td>' +
          '<td>' +
          ((e.statutOriginal === 'suggere' || e.statutOriginal === 'echec') && e.statut !== 'valide'
            ? '<button class="btn small" onclick="validerAppariement(\'' + esc(g.code).replace(/'/g, "\\'") + '\', \'' + esc(e.exPvLibelle).replace(/'/g, "\\'") + '\')">Valider</button> ' +
            '<button class="btn small" onclick="corrigerAppariement(\'' + esc(g.code).replace(/'/g, "\\'") + '\', \'' + esc(e.exPvLibelle).replace(/'/g, "\\'") + '\')">Corriger</button>'
            : (e.statut === 'valide'
              ? '<button class="btn small" onclick="corrigerAppariement(\'' + esc(g.code).replace(/'/g, "\\'") + '\', \'' + esc(e.exPvLibelle).replace(/'/g, "\\'") + '\')">Modifier</button>'
              : '—')) +
          '</td></tr>';
      }).join('');

      const totalCoefs = g.exams.reduce((sum, e) => sum + (parseFloat(e.coef) || 0), 0);
      const badgeMode = g.modeAppariement === 'code'
        ? ' <span class="badge b-VALIDE">appariée par code</span>'
        : (g.modeAppariement === 'intitule'
          ? ' <span class="badge b-SUGGERE">appariée par intitulé — codes différents, à vérifier</span>'
          : '');
      return '<div style="margin:16px 0"><h4>' + esc(g.code) + ' — ' + esc(g.name) + badgeMode + ' (Σ coef: ' + fmt(totalCoefs, 2) + ')</h4>' +
        '<table class="data-table"><thead><tr><th>Épreuve PV</th><th>Épreuve MCC</th><th>Type</th><th>Coef</th><th>Statut</th><th>Actions</th></tr></thead><tbody>' +
        examsHtml + '</tbody></table></div>';
    }).join('');

    // Affiche les contrôles globaux UNIQUEMENT si toutes les UE sont en mode manuel
    const showGlobalControls = ueGroups.length > 0 && ueGroups.every(g => g.modeManuel);

    return '<section class="section-collapsible"><div class="section-head"><h2 style="margin:0">Validation des appariements</h2>' +
      '<label style="margin-left:16px;font-size:13px"><input type="checkbox" id="filterSuggestions"' + (showOnlySuggestions ? ' checked' : '') + '> Afficher uniquement les suggestions</label>' +
      (totalSuggere > 0
        ? '<button class="btn small" id="validerTousSuggere" style="margin-left:16px">✓ Tout valider les ' + totalSuggere + ' suggestion(s)</button>'
        : '') +
      '<button class="btn small ghost section-toggle" data-target="appariements">Masquer</button></div>' +
      '<div id="appariements-content">' +
      '<p class="muted">Total : <b>' + totalAuto + '</b> auto · <b style="color:#d97706">' + totalSuggere + '</b> suggérés · <b style="color:#16a34a">' + totalValide + '</b> validés · <b style="color:#dc2626">' + totalEchec + '</b> échecs · <b style="color:#dc2626;font-weight:700">' + totalNonAppariee + '</b> non appariée(s) · <b>' + totalSansRecalcul + '</b> non recalculée(s)</p>' +
      (showGlobalControls
        ? '<div style="margin-top:16px;padding:12px;background:#f8fafc;border-radius:8px">' +
        '<b>Remplissage rapide (toutes les UE) :</b><br>' +
        '<label style="margin-top:8px;display:inline-block">Type par défaut : <select id="global-defaut-type" style="padding:4px"><option value="">—</option><option value="AC">AC</option><option value="SC">SC</option></select></label> ' +
        '<label style="margin-left:16px">Coef par défaut : <input type="number" id="global-defaut-coef" step="0.25" min="0" style="width:80px;padding:4px" placeholder="1.00"></label> ' +
        '<button class="btn" style="margin-left:16px" onclick="remplirToutGlobal()">Remplir tout</button>' +
        '</div>'
        : '') +
      groupsHtml +
      '<div style="margin-top:24px;text-align:center">' +
      (tousValides
        ? '<button class="btn" id="exportAppariementsFinal">📋 Exporter le référentiel d\'appariement</button>'
        : '<p class="muted">⚠ Export disponible une fois que toutes les UE sont complètes' +
        (nonApparieesNonEditees > 0
          ? ' — et ' + nonApparieesNonEditees + ' UE non appariée(s) à couvrir dans le référentiel.'
          : ' — renseignez tous les types et coefficients.') + '</p>') +
      '</div>' +
      '</div></section>';
  }

  function enregistrerCorrectionManuelle(ueCode, exPvLibelle) {
    const key = getAppariementKey(ueCode, exPvLibelle);
    const inputKey = key.replace(/[^a-zA-Z0-9]/g, '-');

    const libelleInput = document.getElementById('corr-' + inputKey + '-libelle');
    const typeSelect = document.querySelector('select.manual-correction-input[data-key="' + key + '"]');
    const coefInput = document.querySelector('input.manual-correction-input[data-key="' + key + '"]');

    if (!appariementsCorrections[key]) {
      appariementsCorrections[key] = {};
    }

    if (libelleInput && libelleInput.value.trim()) {
      appariementsCorrections[key].libelleMcc = libelleInput.value.trim();
    }

    if (typeSelect && typeSelect.value) {
      appariementsCorrections[key].type = typeSelect.value;
    }

    if (coefInput && coefInput.value !== '') {
      const coef = parseFloat(coefInput.value);
      if (!isNaN(coef)) {
        appariementsCorrections[key].coef = coef;
      }
    }

    appariementsCorrections[key].statut = 'manuel';
  }

  window.validerAppariement = validerAppariement;
  window.corrigerAppariement = corrigerAppariement;

  function exportReferentielAvecCorrections() {
    console.log('=== APPEL DE exportReferentielAvecCorrections ===');
    // Utiliser les données stockées globalement
    const manualData = manualAppariementsData;
    console.log('manualData:', manualData);
    console.log('Object.keys(manualData):', Object.keys(manualData));

    // Vérifier s'il y a des données manuelles
    const hasManualInputs = Object.keys(manualData).length > 0;

    if (!hasRecalcul() && !hasManualInputs) {
      console.log('ARRÊT : pas de données');
      alert('Aucune donnée à exporter : ni recalcul MCC, ni saisie manuelle.');
      return;
    }
    console.log('CONTINUE : données présentes');

    const referentiel = {
      version: 2,
      cohorte: {
        parcours: DATA.meta.fileNameParsed?.parcours || 'INCONNU',
        semestre: DATA.meta.fileNameParsed?.semestre || 'S?',
        annee: DATA.meta.objetParsed?.annee || new Date().getFullYear() + '/' + (new Date().getFullYear() + 1)
      },
      genereLe: new Date().toISOString(),
      ues: {}
    };

    const studentsAll = DATA.students || [];
    const rcAll = (DATA.recalculs && Array.isArray(DATA.recalculs)) ? DATA.recalculs : [];
    if (!studentsAll.length) {
      alert('Données students manquantes.');
      return;
    }

    // Couvrir TOUTES les UE du parcours
    DATA.ues.forEach((ue, i) => {
      if (!ue) return;

      // Premier étudiant qui a réellement cette UE (notes au PV ou recalcul).
      let uEtu = null;
      let rcUe = null;
      for (let s = 0; s < studentsAll.length; s++) {
        const u = (studentsAll[s].ues || [])[i];
        if (!u) continue;
        const rc = (rcAll[s] && Array.isArray(rcAll[s].ues)) ? rcAll[s].ues[i] : null;
        const hasNotes = (u.exams || []).some((ex) => String(ex.raw ?? '').trim() !== '');
        if (hasNotes || rc !== null) { uEtu = u; rcUe = rc; break; }
      }
      if (!uEtu) return;

      // Mode manuel : données manuelles présentes OU pas de rcUe OU UE
      // non appariée (le référentiel exporté couvrira alors ses épreuves
      // saisies à la place du MCC).
      const estNonAppariee = !!(rcUe && rcUe.appariement && rcUe.appariement.statut === 'non_appariee');
      const hasManualForUe = manualData[ue.code] && Object.keys(manualData[ue.code]).length > 0;
      const isManualMode = hasManualForUe || !rcUe || !rcUe.examens || rcUe.examens.length === 0 || estNonAppariee;

      if (isManualMode) {
        const examsPv = uEtu.exams || [];
        if (examsPv.length === 0) return;

        const ueEntry = {
          libelle: ue.name || ue.code,
          ects: uEtu.credits || null,
          epreuves: [],
          appariements: {}
        };

        for (let j = 0; j < examsPv.length; j++) {
          const exPv = examsPv[j];
          const libelle = exPv.name || exPv.code || '—';

          // Essayer plusieurs variantes du libellé pour trouver la correspondance
          const examLibelleVariants = [
            libelle,
            libelle.replace(/ /g, '-'),
            libelle.replace(/-/g, ' '),
            libelle.substring(0, 20)
          ];
          let manualEx = null;
          if (manualData[ue.code]) {
            for (const variant of examLibelleVariants) {
              if (manualData[ue.code][variant]) {
                manualEx = manualData[ue.code][variant];
                break;
              }
            }
          }

          if (manualEx && (manualEx.type || manualEx.libelleMcc)) {
            ueEntry.epreuves.push({
              ref: libelle,
              libelle: manualEx.libelleMcc || libelle,
              type: manualEx.type || '',
              coef: manualEx.coef !== undefined ? manualEx.coef : null,
              origine: 'manuel'
            });

            ueEntry.appariements[libelle] = {
              epreuve: libelle,
              statut: 'valide',
              noteJury: ''
            };
          }
        }

        if (ueEntry.epreuves.length > 0) {
          referentiel.ues[ue.code] = ueEntry;
        }
        return;
      }

      // Mode MCC/référentiel
      const isNonAppariee = !!(rcUe && rcUe.appariement && rcUe.appariement.statut === 'non_appariee');
      const hasExamens = !!(rcUe && rcUe.examens && rcUe.examens.length);
      if (!isNonAppariee && !hasExamens) return;

      const ueEntry = {
        libelle: ue.name || ue.code,
        ects: uEtu.credits || null,
        epreuves: [],
        appariements: {}
      };

      if (hasExamens) {
        rcUe.examens.forEach((ex, j) => {
          if (!ex.libelle) return;
          const exPv = (uEtu.exams || [])[j] || null;
          const exPvLibelle = exPv ? (exPv.name || exPv.code || '—') : '—';
          const key = getAppariementKey(ue.code, exPvLibelle);
          const correction = appariementsCorrections[key];

          ueEntry.epreuves.push({
            ref: ex.libelle,
            libelle: correction?.libelleMcc || ex.libelle,
            type: correction?.type || ex.type || '',
            coef: correction?.coef !== undefined ? correction.coef : (ex.coef_mcc !== null && ex.coef_mcc !== undefined ? ex.coef_mcc : null),
            origine: correction ? 'manuel' : 'mcc'
          });

          const statut = getAppariementStatut(ue.code, exPvLibelle, ex.appariement_statut || 'echec');
          if (statut === 'valide' || statut === 'auto') {
            ueEntry.appariements[exPvLibelle] = {
              epreuve: ex.libelle,
              statut: 'valide',
              noteJury: ''
            };
          }
        });
      }

      if (ueEntry.epreuves.length > 0 || isNonAppariee) {
        referentiel.ues[ue.code] = ueEntry;
      }
    });

    console.log('referentiel.ues:', Object.keys(referentiel.ues));
    console.log('Contenu du référentiel:', JSON.stringify(referentiel, null, 2));

    // Vérifier si le référentiel est vide
    if (Object.keys(referentiel.ues).length === 0) {
      alert('Aucune donnée à exporter : le référentiel est vide.');
      return;
    }

    const blob = new Blob([JSON.stringify(referentiel, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'appariements_' + (DATA.meta.fileNameParsed?.parcours || 'inconnu') +
      '_' + (DATA.meta.fileNameParsed?.semestre || 'S?') +
      '_' + new Date().toISOString().split('T')[0] + '.json';
    a.click();
    URL.revokeObjectURL(url);
  }

  function initSectionToggles() {
    document.querySelectorAll('.section-toggle').forEach((btn) => {
      btn.addEventListener('click', () => {
        const targetId = btn.dataset.target;
        const content = document.getElementById(targetId + '-content');
        if (!content) return;

        const isHidden = content.style.display === 'none';
        content.style.display = isHidden ? '' : 'none';
        btn.textContent = isHidden ? 'Masquer' : 'Afficher';
      });
    });
  }

  function drawSemester() {
    const agg = (notesMode === 'recalc') ? recalcAggregates() : null;
    const R = DATA.redoublants;
    let d, s;
    if (!agg && semMode === 'red' && R && R.matched > 0) {
      d = R.kpis.histSem;
      s = R.kpis.semNote;
    } else if (agg) {
      d = agg.semNote.hist;
      s = agg.semNote;
    } else if (semMode === 'admis') {
      d = DATA.kpis.histSemAdmis;
      s = DATA.kpis.semNoteAdmis;
    } else {
      d = DATA.kpis.histSem;
      s = DATA.kpis.semNote;
    }
    hist(document.getElementById('semCanvas'), d, { lines: vlinesFor(s) });
  }

  function ueCardHtml(ue, i) {
    const agg = (notesMode === 'recalc') ? recalcAggregates() : null;
    const s = (agg && agg.ues[i]) ? agg.ues[i].stats : ue.stats;
    const p = (agg && agg.ues[i])
      ? (s.effectif ? Math.round(s.acquis / s.effectif * 100) : null)
      : acqPct(ue);
    const acqSpan = p === null
      ? '<span class="acq-cell">ACQ <b>—</b></span>'
      : '<span class="acq-cell ' + acqCls(p) + '">ACQ <b>' + p + ' %</b></span>';
    const sigSpan = (s.std === null || s.std === undefined)
      ? '<span class="sigma-cell">σ <b>—</b></span>'
      : '<span class="sigma-cell ' + sigmaCls(s.std) + '">σ <b>' + fmt(s.std) + '</b></span>';
    return '<div class="ue-card" data-ue="' + i + '">' +
      '<div class="code">' + esc(ue.code) + '</div>' +
      '<div class="name">' + esc(ue.name || '—') + '</div>' +
      '<div class="ue-mini"><canvas data-mini="' + i + '"></canvas></div>' +
      '<div class="row"><span>Eff. <b>' + s.effectif + '</b></span><span>Admis <b>' + s.acquis + '</b></span></div>' +
      '<div class="row"><span>Moy. <b>' + fmt(s.mean) + '</b></span>' + acqSpan + '</div>' +
      '<div class="row">' +
      (ue.nbSessionPrecedente ? '<span>Sess. préc. <b>' + ue.nbSessionPrecedente + '</b></span>' : '<span></span>') +
      sigSpan + '</div>' +
      '</div>';
  }

  function acqTd(p) {
    return p === null
      ? '<td class="acq-cell">—</td>'
      : '<td class="acq-cell ' + acqCls(p) + '">' + p + ' %</td>';
  }
  function sigmaTd(v) {
    return '<td class="sigma-cell' + (v !== null && v !== undefined ? ' ' + sigmaCls(v) : '') + '">' + fmt(v) + '</td>';
  }

  function ueStatsTableHtml() {
    const agg = (notesMode === 'recalc') ? recalcAggregates() : null;
    const rows = DATA.ues.map((ue, i) => {
      const s = (agg && agg.ues[i]) ? agg.ues[i].stats : ue.stats;
      const c = ue.statsSessionCourante;
      const sessPrec = (agg && agg.ues[i]) ? (agg.ues[i].def && ue.nbSessionPrecedente ? ue.nbSessionPrecedente : ue.nbSessionPrecedente) : ue.nbSessionPrecedente;
      const acqP = (agg && agg.ues[i])
        ? (s.effectif ? Math.round(s.acquis / s.effectif * 100) : null)
        : acqPct(ue);
      return '<tr data-i="' + i + '">' +
        '<td class="mono">' + esc(ue.code) + '</td>' +
        '<td>' + esc(ue.name || '—') + '</td>' +
        '<td>' + s.effectif + '</td><td>' + s.acquis + '</td>' +
        acqTd(acqP) +
        '<td>' + fmt(s.mean) + '</td><td>' + fmt(s.median) + '</td>' +
        sigmaTd(s.std) +
        '<td>' + fmt(s.max, 3) + '</td><td>' + fmt(s.min, 3) + '</td>' +
        '<td>' + sessPrec + '</td>' +
        '<td class="cur">' + c.effectif + '</td><td class="cur">' + fmt(c.mean) + '</td>' +
        '</tr>';
    }).join('');
    return '<section class="section-collapsible"><div class="section-head"><h2 style="margin:0">Statistiques par UE</h2>' +
      notesToggleHtml() +
      '<div class="actions">' +
      '<a class="btn small" href="api/export.php?token=' + TOKEN + '&type=csv:stats_ue">CSV — toutes notes</a>' +
      '<a class="btn small ghost" href="api/export.php?token=' + TOKEN + '&type=csv:stats_ue_cur">CSV — session courante</a>' +
      '<button class="btn small ghost section-toggle" data-target="ue-stats">Masquer</button>' +
      '</div></div>' +
      '<div id="ue-stats-content">' +
      '<div class="table-wrap"><table id="ueStatsTable"><thead><tr>' +
      '<th>CODE</th><th>Matière</th>' +
      '<th data-numeric="1">Eff.</th><th data-numeric="1">Admis (≥10)</th>' +
      '<th data-numeric="1">ACQ %</th><th data-numeric="1">Moy.</th><th data-numeric="1">Méd.</th>' +
      '<th data-numeric="1">σ</th><th data-numeric="1">Max</th><th data-numeric="1">Min</th>' +
      '<th data-numeric="1" title="Acquis obtenus en session précédente">Sess. préc.</th>' +
      '<th data-numeric="1" title="Variante : session courante uniquement">Eff. (cur.)</th>' +
      '<th data-numeric="1" title="Variante : session courante uniquement">Moy. (cur.)</th>' +
      '</tr></thead><tbody>' + rows + '</tbody></table></div>' +
      '<p class="muted" id="thHint">' + (notesMode === 'recalc' ? '<b>Notes recalculées</b> (moyennes UE issues du MCC ; UE non recalculée = note PV conservée ; « Sess. préc. » et session courante non recalculées). ' : '') + 'ACQ &lt; ' + THRESH.acqLow + ' % en rouge, &gt; ' + THRESH.acqHigh + ' % en bleu · σ &gt; ' + THRESH.sigma + ' en rouge (modifiables via ⚙). Clic sur un en-tête : trier · clic sur une ligne : détail de la matière.</p>' +
      '</div>' +
      '</section>';
  }

  function bindTableSort(table) {
    if (!table) return;
    let state = { col: null, dir: 1 };
    table.querySelectorAll('thead th').forEach((th, idx) => {
      const col = idx + 1;
      const isNum = th.dataset.numeric === '1';
      th.addEventListener('click', () => {
        state = state.col === col ? { col: col, dir: -state.dir } : { col: col, dir: 1 };
        const tbody = table.querySelector('tbody');
        const rows = Array.from(tbody.querySelectorAll('tr'));
        rows.sort((a, b) => {
          const va = a.children[col - 1].textContent.trim();
          const vb = b.children[col - 1].textContent.trim();
          if (isNum) {
            const na = parseFloat(String(va).replace(',', '.'));
            const nb = parseFloat(String(vb).replace(',', '.'));
            if (!isNaN(na) && !isNaN(nb)) return (na - nb) * state.dir;
            if (!isNaN(na)) return -state.dir;
            if (!isNaN(nb)) return state.dir;
            return 0;
          }
          return String(va).localeCompare(String(vb), 'fr') * state.dir;
        });
        rows.forEach((r) => tbody.appendChild(r));
      });
    });
  }

  function redoublantsHtml() {
    const R = DATA.redoublants;
    if (!R) return '';
    const src = DATA.meta.redoublantSource ? ' — liste : ' + esc(DATA.meta.redoublantSource) : '';
    if (R.matched === 0) {
      return '<section class="section-collapsible"><div class="section-head"><h2 style="margin:0">Redoublants</h2>' +
        '<button class="btn small ghost section-toggle" data-target="redoublants">Masquer</button></div>' +
        '<div id="redoublants-content"><p class="muted">' + R.requested +
        ' identifiant(s) fourni(s), mais aucun ne figure dans ce fichier ' +
        '(la liste contient probablement des redoublants d\'autres parcours, ou des identifiants mal lus).</p></div></section>';
    }
    const k = R.kpis;
    const rep = k.repartition || {};
    const pct = (n) => k.effectif ? (n / k.effectif * 100).toFixed(1).replace('.', ',') + ' %' : '—';
    const rows = R.ues.map((s, i) =>
      '<tr data-i="' + i + '">' +
      '<td class="mono">' + esc(s.code) + '</td>' +
      '<td>' + esc(s.name || '—') + '</td>' +
      '<td>' + s.effectif + '</td><td>' + s.acquis + '</td>' +
      '<td>' + fmt(s.mean) + '</td><td>' + fmt(s.median) + '</td>' +
      sigmaTd(s.std) +
      '<td>' + fmt(s.max, 3) + '</td><td>' + fmt(s.min, 3) + '</td>' +
      '</tr>'
    ).join('');
    return '<section class="section-collapsible"><div class="section-head"><h2 style="margin:0">Redoublants — ' + R.matched + ' étudiant(s) du fichier sur ' + R.requested + ' identifiant(s) fournis' + src + '</h2>' +
      '<button class="btn small ghost section-toggle" data-target="redoublants">Masquer</button></div>' +
      '<div id="redoublants-content">' +
      '<div class="kpis-row">' + kpiCards([
        ['Effectif', k.effectif, 'redoublants présents'],
        ['ADM', rep.ADM || 0, pct(rep.ADM || 0)],
        ['AJ', rep.AJ || 0, pct(rep.AJ || 0)],
        ['DEF', rep.DEF || 0, pct(rep.DEF || 0)],
        ['Moyenne sem.', fmt(k.semNote.mean)],
        ['Médiane sem.', fmt(k.semNote.median)],
        ['Écart-type sem.', fmt(k.semNote.std)],
        ['Moyenne (admis)', fmt(k.semNoteAdmis.mean), 'n = ' + (k.semNoteAdmis.n || 0)]
      ]) + '</div>' +
      '<h3>Par matière</h3>' +
      '<div class="table-wrap"><table class="redou-table"><thead><tr>' +
      '<th>CODE</th><th>Matière</th>' +
      '<th data-numeric="1">Eff.</th><th data-numeric="1">Admis (≥10)</th>' +
      '<th data-numeric="1">Moy.</th><th data-numeric="1">Méd.</th>' +
      '<th data-numeric="1">σ</th><th data-numeric="1">Max</th><th data-numeric="1">Min</th>' +
      '</tr></thead><tbody>' + rows + '</tbody></table></div>' +
      '<p class="muted">Clic sur une ligne : détail de la matière (bascule « Redoublants »).</p>' +
      '</div>' +
      '</section>';
  }

  function absencesHtml() {
    const list = DATA.absences || [];
    // Coloration par nombre d'absences : 1 vert, 2 bleu, 3 orange, 4 violet, 5+ rouge.
    const ABS_COLORS = ['#16a34a', '#2563eb', '#d97706', '#7c3aed', '#dc2626'];
    const cnt = (v) => {
      const n = Number(v) || 0;
      const color = n === 0 ? '' : (n >= 5 ? ABS_COLORS[4] : ABS_COLORS[n - 1]);
      return '<td' + (color ? ' style="color:' + color + ';font-weight:700"' : '') + '>' + v + '</td>';
    };
    const rows = list.map((r) =>
      '<tr class="clickable student-row" data-id="' + esc(r.id) + '" data-nom="' + esc(r.nom) + '" data-prenom="' + esc(r.prenom) + '">' +
      '<td class="mono">' + esc(r.id) + '</td><td>' + esc(r.nom) + '</td><td>' + esc(r.prenom) + '</td>' +
      cnt(r.DIS) + cnt(r.ABJ) + cnt(r.ABI) + '</tr>'
    ).join('');
    return '<section class="section-collapsible"><div class="section-head"><h2 style="margin:0">Défaillants au semestre avec absences (' + list.length + ') — liste jury</h2>' +
      '<a class="btn small" href="api/export.php?token=' + TOKEN + '&type=csv:absences">CSV</a>' +
      '<button class="btn small ghost section-toggle" data-target="absences">Masquer</button></div>' +
      '<div id="absences-content">' +
      (list.length
        ? '<div class="table-wrap"><table><thead><tr><th>N°Etu</th><th>Nom</th><th>Prénom</th><th>DIS</th><th>ABJ</th><th>ABI</th></tr></thead><tbody>' + rows + '</tbody></table></div>'
        : '<p class="muted">Aucun étudiant.</p>') +
      '<p class="muted">Clic sur une ligne : fiche de l\'étudiant.</p>' +
      '</div>' +
      '</section>';
  }

  function borderlineHtml() {
    const list = DATA.borderline || [];
    const rows = list.map((r) =>
      '<tr class="clickable student-row" data-id="' + esc(r.id) + '" data-nom="' + esc(r.nom) + '" data-prenom="' + esc(r.prenom) + '">' +
      '<td class="mono">' + esc(r.id) + '</td><td>' + esc(r.nom) + '</td><td>' + esc(r.prenom) + '</td>' +
      '<td>' + fmt(r.note, 3) + '</td><td class="mono">' + esc(r.ueCode) + '</td><td>' + esc(r.ueName) + '</td></tr>'
    ).join('');
    return '<section class="section-collapsible"><div class="section-head"><h2 style="margin:0">Notes de matières entre 9,95 et 10 (' + list.length + ')</h2>' +
      '<a class="btn small" href="api/export.php?token=' + TOKEN + '&type=csv:borderline">CSV</a>' +
      '<button class="btn small ghost section-toggle" data-target="borderline">Masquer</button></div>' +
      '<div id="borderline-content">' +
      (list.length
        ? '<div class="table-wrap"><table><thead><tr><th>N°Etu</th><th>Nom</th><th>Prénom</th><th>Note</th><th>CODE UE</th><th>Matière</th></tr></thead><tbody>' + rows + '</tbody></table></div>'
        : '<p class="muted">Aucun étudiant.</p>') +
      '<p class="muted">Clic sur une ligne : fiche de l\'étudiant.</p>' +
      '</div>' +
      '</section>';
  }

  function semBorderlineHtml() {
    const list = DATA.semBorderline || [];
    const rows = list.map((r) =>
      '<tr class="clickable student-row" data-id="' + esc(r.id) + '" data-nom="' + esc(r.nom) + '" data-prenom="' + esc(r.prenom) + '">' +
      '<td class="mono">' + esc(r.id) + '</td><td>' + esc(r.nom) + '</td><td>' + esc(r.prenom) + '</td>' +
      '<td>' + fmt(r.note, 3) + '</td><td>' + badge(r.resultat) + '</td></tr>'
    ).join('');
    return '<section class="section-collapsible"><div class="section-head"><h2 style="margin:0">Notes de semestre entre 9,95 et 10 (' + list.length + ')</h2>' +
      '<a class="btn small" href="api/export.php?token=' + TOKEN + '&type=csv:sem_borderline">CSV</a>' +
      '<button class="btn small ghost section-toggle" data-target="sem-borderline">Masquer</button></div>' +
      '<div id="sem-borderline-content">' +
      (list.length
        ? '<div class="table-wrap"><table><thead><tr><th>N°Etu</th><th>Nom</th><th>Prénom</th><th>Note sem.</th><th>Résultat</th></tr></thead><tbody>' + rows + '</tbody></table></div>'
        : '<p class="muted">Aucun étudiant.</p>') +
      '<p class="muted">Clic sur une ligne : fiche de l\'étudiant.</p>' +
      '</div>' +
      '</section>';
  }

  function examAbsencesHtml() {
    const subjects = DATA.ues || [];
    if (!subjects.length) return '';

    // Type d'épreuve (AC/SC) connu via MCC/référentiel (recalculs) ou saisie
    // manuelle — affiché uniquement lorsqu'il est disponible.
    const rcAll = (DATA.recalculs && Array.isArray(DATA.recalculs)) ? DATA.recalculs : [];
    function typeEpreuveConnue(ueIdx, exPvLibelle) {
      // 1) Recalculs : première entrée qui porte cette UE avec des examens.
      for (let i = 0; i < rcAll.length; i++) {
        const rc = rcAll[i];
        if (!rc || !Array.isArray(rc.ues)) continue;
        const rUe = rc.ues[ueIdx];
        if (!rUe || !rUe.examens) continue;
        for (const ex of rUe.examens) {
          if (ex && ex.libelle && ex.type &&
            ex.libelle === exPvLibelle) {
            return ex.type;
          }
        }
        // Fallback positionnel : le libellé du PV est tronqué, on ne peut
        // pas comparer — on s'en tient à la correspondance par libellé.
      }
      // 2) Saisie manuelle.
      const man = manualAppariementsData ? (manualAppariementsData[subjects[ueIdx] ? subjects[ueIdx].code : ''] || {}) : {};
      for (const [lib, data] of Object.entries(man)) {
        if (data && data.type && lib === exPvLibelle) return data.type;
      }
      return '';
    }
    const typeColor = (t) => (t === 'SC' ? '#2563eb' : t === 'AC' ? '#dc2626' : '');

    const rows = subjects.map((subj, ueIdx) => {
      const examMap = {};
      (subj.exams || []).forEach((ex, idx) => {
        const key = ex.name || ex.code || ('Épreuve ' + (idx + 1));
        if (!examMap[key]) examMap[key] = { display: ex.name || ex.code || ('Épreuve ' + (idx + 1)), DIS: 0, ABI: 0, ABJ: 0 };
        Object.entries(ex.rawCounts || {}).forEach(([code, n]) => {
          const c = Number(n) || 0;
          if (code === 'DIS') examMap[key].DIS += c;
          else if (code === 'ABI') examMap[key].ABI += c;
          else if (code === 'ABJ') examMap[key].ABJ += c;
        });
      });
      const examBlocks = Object.values(examMap).map((c) => {
        // Couleur par code : ABJ vert, ABI orange, DIS violet.
        const ABJ_COLOR = '#16a34a';
        const ABI_COLOR = '#d97706';
        const DIS_COLOR = '#7c3aed';
        const parts = [];
        if (c.DIS) parts.push('<span style="color:' + DIS_COLOR + ';font-weight:600">DIS ' + c.DIS + '</span>');
        if (c.ABI) parts.push('<span style="color:' + ABI_COLOR + ';font-weight:600">ABI ' + c.ABI + '</span>');
        if (c.ABJ) parts.push('<span style="color:' + ABJ_COLOR + ';font-weight:600">ABJ ' + c.ABJ + '</span>');
        const has = parts.length > 0;
        const type = typeEpreuveConnue(ueIdx, c.display);
        const typeHtml = type
          ? ' <span style="color:' + typeColor(type) + ';font-weight:700">(' + esc(type) + ')</span>'
          : '';
        return '<div class="exam-abs-block"><div class="exam-abs-name">' + esc(c.display) + typeHtml + '</div>' +
          '<div class="' + (has ? 'exam-abs-yes' : 'exam-abs-no') + '">' + (has ? parts.join(' · ') : 'aucune absence') + '</div></div>';
      }).join('');
      return '<tr><td>' + esc(subj.name || subj.code) + '</td>' +
        '<td class="exam-abs-cell">' + (examBlocks || '<span class="muted">Aucune épreuve</span>') + '</td></tr>';
    }).join('');

    return '<section class="section-collapsible"><div class="section-head"><h2 style="margin:0">Absences par épreuve (DIS / ABI / ABJ)</h2>' +
      '<button class="btn small ghost section-toggle" data-target="exam-absences">Masquer</button></div>' +
      '<div id="exam-absences-content">' +
      '<p class="muted">Une matière par ligne ; les épreuves sont listées en dessous. Rouge quand il y a des absences.</p>' +
      '<div class="table-wrap"><table id="examAbsTable"><thead><tr><th>Matière</th><th>Épreuves</th></tr></thead><tbody>' + rows + '</tbody></table></div>' +
      '</div>' +
      '</section>';
  }

  function anomaliesHtml() {
    const A = DATA.anomalies || [];
    if (!A.length) return '';
    const labels = {
      ue_note_vide: 'Case(s) d\'épreuve(s) vide(s) — donnée manquante',
      ue_single_note: 'Une seule note notée (DEF + moyenne UE non calculée)',
      sem_def_incoherent: 'DEF en UE mais incohérent au semestre'
    };
    const counts = { ue_note_vide: 0, ue_single_note: 0, sem_def_incoherent: 0 };
    A.forEach((a) => { if (counts[a.type] !== undefined) counts[a.type]++; });

    const byStudent = {};
    for (const a of A) {
      if (!byStudent[a.id]) byStudent[a.id] = { id: a.id, nom: a.nom, prenom: a.prenom, issues: [] };
      byStudent[a.id].issues.push(a);
    }
    const students = Object.values(byStudent);

    const rows = students.map((s) =>
      '<tr class="clickable student-row" data-id="' + esc(s.id) + '" data-nom="' + esc(s.nom) + '" data-prenom="' + esc(s.prenom) + '">' +
      '<td class="mono">' + esc(s.id) + '</td><td>' + esc(s.nom) + '</td><td>' + esc(s.prenom) + '</td>' +
      '<td>' + s.issues.map((a) =>
        (a.ueName ? '<div>' + esc(a.ueName) + '</div>' : '') +
        '<div class="muted">' + esc(a.message) + '</div>'
      ).join('') + '</td></tr>'
    ).join('');

    return '<section class="anom-section section-collapsible"><div class="section-head"><h2 style="margin:0">Contrôles PV provisoire <span class="muted" style="font-weight:normal">(à masquer pour un PV définitif)</span></h2>' +
      '<button class="btn small ghost section-toggle" id="anomToggle" data-target="anomalies">Masquer</button></div>' +
      '<div id="anomalies-content">' +
      '<p class="muted">' +
      esc(labels.ue_note_vide) + ' : ' + (counts.ue_note_vide || 0) + ' · ' +
      esc(labels.ue_single_note) + ' : ' + (counts.ue_single_note || 0) + ' · ' +
      esc(labels.sem_def_incoherent) + ' : ' + (counts.sem_def_incoherent || 0) + '</p>' +
      '<div class="table-wrap"><table><thead><tr><th>N°Etu</th><th>Nom</th><th>Prénom</th><th>Problème(s)</th></tr></thead><tbody>' + rows + '</tbody></table></div>' +
      '</div>' +
      '</section>';
  }

  function bindStudentLinks() {
    document.querySelectorAll('.student-row').forEach((tr) => {
      tr.addEventListener('click', () => openStudent(tr.dataset.id, tr.dataset.nom, tr.dataset.prenom));
    });
  }

  function examSource(ue, R) {
    if (ueMode === 'red' && R && R.ues && R.ues[currentUe] && R.ues[currentUe].effectif > 0) {
      return { exams: R.ues[currentUe].exams || [], label: 'redoublants uniquement' };
    }
    if (ueMode === 'cur') {
      return { exams: ue.examsSessionCourante || [], label: 'session courante uniquement' };
    }
    return { exams: ue.exams || [], label: 'toutes notes' };
  }

  function drawExams(ue) {
    const src = examSource(ue, DATA.redoublants);
    const cap = document.getElementById('examsCaption');
    if (cap) cap.textContent = ' — ' + src.label;
    const grid = document.getElementById('examsGrid');
    if (!grid) return;
    grid.innerHTML = src.exams.map((ex) =>
      '<div class="exam-card">' +
      '<div class="code">' + esc(ex.code || '—') + '</div>' +
      '<div class="name">' + esc(ex.name || 'Épreuve') + '</div>' +
      '<div class="row"><span>n = <b>' + ((ex.stats && ex.stats.n) || 0) + '</b></span><span>moy. <b>' + fmt(ex.stats ? ex.stats.mean : null) + '</b></span></div>' +
      '<div class="exam-mini"><canvas></canvas></div>' +
      (ex.rawCounts && Object.keys(ex.rawCounts).length
        ? '<div class="muted raws">' + Object.entries(ex.rawCounts).map(([k, v]) => esc(k) + ' × ' + v).join(' · ') + '</div>'
        : '') +
      '</div>'
    ).join('');
    grid.querySelectorAll('.exam-card canvas').forEach((cv, k) => {
      hist(cv, (src.exams[k] && src.exams[k].hist) || { labels: [], counts: [] },
        { lines: vlinesFor(src.exams[k] ? src.exams[k].stats : null), color: 'rgba(22,163,74,0.45)' });
    });
  }

  function renderUeDetail(i) {
    destroyAllCharts();
    currentUe = i;
    const ue = DATA.ues[i];
    const R = DATA.redoublants;
    const red = (R && R.ues && R.ues[i]) ? R.ues[i] : null;
    if (ueMode === 'red' && !(red && red.effectif > 0)) ueMode = 'all';

    const main = document.getElementById('main');
    main.innerHTML =
      '<a class="back" href="#" id="backOv">← Retour aux matières</a>' +
      '<section>' +
      '<h2><span class="mono">' + esc(ue.code) + '</span> — ' + esc(ue.name || 'Matière') + '</h2>' +
      '<div class="toggle"><button id="ueAll" class="' + (ueMode === 'all' ? 'active' : '') + '">Toutes notes</button>' +
      '<button id="ueCur" class="' + (ueMode === 'cur' ? 'active' : '') + '">Session courante uniquement</button>' +
      (red && red.effectif > 0
        ? '<button id="ueRed" class="' + (ueMode === 'red' ? 'active' : '') + '">Redoublants (' + red.effectif + ')</button>'
        : '') +
      '</div>' +
      '<div class="cards" id="ueKpis"></div>' +
      '<div class="chart-grid" style="margin-top:16px">' +
      '<div class="chart-box"><canvas id="ueCanvas"></canvas></div>' +
      '<div class="chart-box">' +
      '<canvas id="ueResCanvas"></canvas>' +
      '<div id="ueResNote" class="muted hidden">Répartition par mention non calculée pour le sous-groupe redoublants.</div>' +
      '</div>' +
      '</div>' +
      '<h3>Épreuves <span class="muted" id="examsCaption"></span></h3>' +
      '<div class="exams-grid" id="examsGrid"></div>' +
      '</section>';

    document.getElementById('backOv').addEventListener('click', (e) => { e.preventDefault(); renderOverview(); });
    document.getElementById('ueAll').addEventListener('click', () => { ueMode = 'all'; updateUeParts(); });
    document.getElementById('ueCur').addEventListener('click', () => { ueMode = 'cur'; updateUeParts(); });
    const redBtn = document.getElementById('ueRed');
    if (redBtn) redBtn.addEventListener('click', () => { ueMode = 'red'; updateUeParts(); });

    updateUeParts();
  }

  function updateUeParts() {
    const ue = DATA.ues[currentUe];
    const R = DATA.redoublants;
    const red = (R && R.ues && R.ues[currentUe]) ? R.ues[currentUe] : null;
    const isRed = ueMode === 'red' && red && red.effectif > 0;

    let s, d, sub;
    if (isRed) {
      s = red;
      d = red.hist;
      sub = 'redoublants uniquement (n = ' + s.effectif + ')';
    } else if (ueMode === 'cur') {
      s = ue.statsSessionCourante;
      d = ue.histSessionCourante;
      sub = 'session courante uniquement';
    } else {
      s = ue.stats;
      d = ue.hist;
      sub = 'toutes notes';
    }

    const stdCls = (s.std !== null && s.std !== undefined)
      ? 'sigma-cell ' + sigmaCls(s.std) : 'sigma-cell';
    document.getElementById('ueKpis').innerHTML = kpiCards([
      ['Effectif', s.effectif, sub],
      ['Admis (note ≥ 10)', s.acquis, s.effectif ? (s.acquis / s.effectif * 100).toFixed(1).replace('.', ',') + ' %' : ''],
      ['Défaillants (DEF)', s.def],
      ['Moyenne /20', fmt(s.mean)],
      ['Médiane', fmt(s.median)],
      ['Écart-type', fmt(s.std), '', stdCls],
      ['Note la plus haute', fmt(s.max, 3)],
      ['Note la plus basse', fmt(s.min, 3)]
    ]);
    document.getElementById('ueAll').classList.toggle('active', ueMode === 'all');
    document.getElementById('ueCur').classList.toggle('active', ueMode === 'cur');
    const redBtn = document.getElementById('ueRed');
    if (redBtn) redBtn.classList.toggle('active', isRed);

    hist(document.getElementById('ueCanvas'), d, { lines: vlinesFor(s) });

    const cv = document.getElementById('ueResCanvas');
    const note = document.getElementById('ueResNote');
    if (cv.__chart) {
      const idx = charts.indexOf(cv.__chart);
      if (idx !== -1) charts.splice(idx, 1);
      cv.__chart.destroy();
    }
    if (isRed) {
      cv.classList.add('hidden');
      note.classList.remove('hidden');
    } else {
      cv.classList.remove('hidden');
      note.classList.add('hidden');
      const rp = ue.repartition || {};
      const order = ['ACQ', 'NACQ', 'DEF', 'ABJ', 'ABI', 'DIS'];
      const keys = order.filter((k) => rp[k] > 0);
      const colors = { ACQ: '#16a34a', NACQ: '#d97706', DEF: '#dc2626', ABJ: '#2563eb', ABI: '#7c3aed', DIS: '#991b1b' };
      cv.__chart = new Chart(cv, {
        type: 'bar',
        data: {
          labels: keys,
          datasets: [{ data: keys.map((k) => rp[k]), backgroundColor: keys.map((k) => colors[k] || '#64748b'), borderWidth: 0, barPercentage: 0.8 }]
        },
        options: {
          indexAxis: 'y',
          responsive: true,
          maintainAspectRatio: false,
          scales: { x: { beginAtZero: true, ticks: { precision: 0 } } },
          plugins: {
            legend: { display: false },
            title: { display: true, text: 'Résultats par mention', font: { size: 13 } },
            tooltip: { callbacks: { label: (item) => item.raw + ' étudiant(s)' } }
          }
        }
      });
      charts.push(cv.__chart);
    }

    drawExams(ue);
  }

  function problemUeCodes(studentId) {
    const codes = new Set();
    for (const a of (DATA.anomalies || [])) {
      if (a.id === studentId && a.ueCode) codes.add(a.ueCode);
    }
    return codes;
  }

  /* ---------- simulateur de modifications jury (front, sessionStorage) ----------
   * Aligné sur src/NoteRecalculator.php (règles ECI + arbitrages confirmés) :
   *  - note saisie → la mention d'origine s'efface, la note prime ;
   *  - SC : ABI → 0/20 compté ; ABJ → épreuve retirée ;
   *  - AC : ABI → DEF ; ABJ → DEF par défaut (décision jury hors périmètre
   *    du simulateur : pour simuler une dispense, mettre DIS ou une note) ;
   *  - DIS (normalisé 'vide' par le parser) → épreuve exclue ;
   *  - toutes épreuves en absence sans aucune note → DEF UE ;
   *  - note unique résiduale → DEF UE (moyenne non calculable) ;
   *  - moyenne UE = Σ(note×coef)/Σcoef ; DEF dans une UE → semestre DEF sans moyenne ;
   *  - ECTS de l'UE = Σ coef_mcc de ses épreuves (règle faculté) ;
   *    moyenne semestre = Σ(moy UE×ECTS)/ΣECTS ;
   *  - « valider UE » → points ajoutés à l'épreuve notée la plus basse pour
   *    atteindre exactement 10/20 de moyenne UE (uniquement si ≥ 2 notes).
   * Overrides : simuOverrides[studentIdx][ueIdx] = { examens: {examIdx: {note}|{mention}}, validerUe: bool } */
  let simuOverrides = {};
  try {
    const savedSimu = sessionStorage.getItem('apoSimuOverrides');
    if (savedSimu) simuOverrides = JSON.parse(savedSimu);
  } catch (e) { /* ignoré */ }
  function saveSimuOverrides() {
    try { sessionStorage.setItem('apoSimuOverrides', JSON.stringify(simuOverrides)); } catch (e) { /* ignoré */ }
  }
  function simuAt(studentIdx, ueIdx) {
    return (simuOverrides[studentIdx] && simuOverrides[studentIdx][ueIdx]) || null;
  }
  function setSimu(studentIdx, ueIdx, patch) {
    if (!simuOverrides[studentIdx]) simuOverrides[studentIdx] = {};
    simuOverrides[studentIdx][ueIdx] = Object.assign({}, simuOverrides[studentIdx][ueIdx], patch);
    saveSimuOverrides();
  }
  function clearSimu(studentIdx) {
    delete simuOverrides[studentIdx];
    saveSimuOverrides();
  }

  /**
   * Recalcul simulé d'un étudiant (règles NoteRecalculator.php, en front).
   * @param {number} studentIdx index dans DATA.students
   * @returns {object|null} { ues: [parallèle à students[i].ues : null ou
   *   {moyenne, statut, defaut, ueDef, ects, modifiees:[…]}],
   *   semestre: {statut, moyenne} }
   */
  function simulateStudent(studentIdx) {
    const s = (DATA.students || [])[studentIdx];
    if (!s) return null;
    const rc = recalculAt(studentIdx);
    const rcUes = (rc && Array.isArray(rc.ues)) ? rc.ues : [];
    const uesPv = s.ues || [];

    const out = { ues: [], semestre: null };
    let somC = 0, somN = 0, ueManquantes = 0, semDef = false;

    for (let k = 0; k < uesPv.length; k++) {
      const up = uesPv[k];
      const r = rcUes[k] || null;
      const ov = simuAt(studentIdx, k);

      // UE non recalculée (session précédente, non appariée, vide) :
      // note/résultat du PV conservés — pas de simulation possible.
      if (!r || !Array.isArray(r.examens) || r.examens.length === 0) {
        out.ues.push({ moyenne: up.note, statut: up.resultat || null, simulee: false });
        continue;
      }

      // Copie des épreuves du serveur + application des overrides.
      const exams = r.examens.map((ex) => Object.assign({}, ex));
      let modifiees = [];
      if (ov && ov.examens) {
        for (const [idxStr, patch] of Object.entries(ov.examens)) {
          const idx = Number(idxStr);
          if (!exams[idx]) continue;
          if (patch.note !== undefined && patch.note !== null && patch.note !== '') {
            // Note saisie : la mention d'origine s'efface, la note prime.
            exams[idx].note_recalc = Number(patch.note);
            exams[idx].statut_pv = 'note';
            exams[idx]._simulee = 'note';
            modifiees.push({ examIdx: idx, libelle: exams[idx].libelle, action: 'note', valeur: Number(patch.note) });
          } else if (patch.mention) {
            // Mention saisie (ABI / ABJ / DIS).
            exams[idx]._simulee = String(patch.mention).toUpperCase();
            modifiees.push({ examIdx: idx, libelle: exams[idx].libelle, action: 'mention', valeur: exams[idx]._simulee });
          }
        }
      }

      // ---- Règles NoteRecalculator.php, épreuve par épreuve ----
      const notes = [];
      let enDEF = false;
      let nNotes = 0;
      let nAbseences = 0;
      for (const ex of exams) {
        const type = String(ex.type || '').toUpperCase();
        const coef = (ex.coef_mcc !== null && ex.coef_mcc !== undefined) ? Number(ex.coef_mcc) : 1.0;
        let statut = String(ex._simulee !== undefined ? ex._simulee : String(ex.statut_pv || '')).toUpperCase();
        if (statut === 'Vide' || statut === 'VIDE') statut = ''; // DIS normalisé en 'vide' par le parser
        if (statut === 'DIS') statut = ''; // DIS = pas de note, épreuve exclue
        if (statut === 'NOTE') {
          const note = (ex._simulee === 'note') ? Number(ex.note_recalc) : Number(ex.note_recalc);
          notes.push({ coef: coef, note: note });
          nNotes++;
          continue;
        }
        if (statut === 'ABI') nAbseences++;
        if (statut === 'ABJ') nAbseences++;
        if (type === 'SC') {
          if (statut === 'ABI') { notes.push({ coef: coef, note: 0.0 }); nNotes++; }
          // ABJ sur SC → retirée ; case vide → exclue.
        } else {
          // AC
          if (statut === 'ABI') enDEF = true;
          else if (statut === 'ABJ') enDEF = true; // DEF par défaut (règlement)
          // case vide → exclue.
        }
      }

      // Toutes épreuves en absence sans aucune note → DEF UE.
      if (nAbseences > 0 && notes.length === 0) {
        out.ues.push({ moyenne: null, statut: 'DEF', defaut: true, ueDef: true, simulee: true, modifiees: modifiees });
        semDef = true; ueManquantes++;
        continue;
      }
      // Aucune note du tout → PV conservé, pas de recalcul.
      if (notes.length === 0) {
        out.ues.push({ moyenne: up.note, statut: up.resultat || null, simulee: false });
        continue;
      }
      // DEF quelconque → UE défaillante, sans moyenne.
      if (enDEF) {
        out.ues.push({ moyenne: null, statut: 'DEF', defaut: true, ueDef: true, simulee: true, modifiees: modifiees });
        semDef = true; ueManquantes++;
        continue;
      }

      // ECTS de l'UE = Σ coef_mcc de toutes ses épreuves (règle faculté).
      let ects = 0;
      for (const ex of exams) {
        if (ex.coef_mcc !== null && ex.coef_mcc !== undefined) ects += Number(ex.coef_mcc);
      }
      if (!(ects > 0)) ects = Number(up.credits) || 0;

      // Option « valider UE » — réservée aux cas liminaires : la moyenne UE
      // doit déjà être >= 9,95 et < 10. Le delta minimal (pas de 0,01) est
      // ajouté à la note notée la plus basse pour que la moyenne affiche
      // exactement 10,000 (notes à 3 décimales, plafond 20/20).
      if (ov && ov.validerUe && notes.length >= 2) {
        const somCue = notes.reduce((a, n) => a + n.coef, 0);
        const somNue = notes.reduce((a, n) => a + n.note * n.coef, 0);
        const moyAvant = somCue > 0 ? somNue / somCue : 0;
        if (moyAvant >= 9.95 && moyAvant < 10) {
          // Indices des épreuves comptant comme note (overrides compris).
          const idxNotes = [];
          exams.forEach((ex, i) => {
            if (ex.note_recalc === null || ex.note_recalc === undefined) return;
            if (ex.statut_pv !== 'note' && ex._simulee !== 'note') return;
            idxNotes.push(i);
          });
          // Note la plus basse.
          let idxMin = -1, noteMin = Infinity;
          idxNotes.forEach((i) => {
            const n = Number(exams[i].note_recalc);
            if (n < noteMin) { noteMin = n; idxMin = i; }
          });
          if (idxMin >= 0) {
            const cMin = Number(exams[idxMin].coef_mcc) || 1;
            // Recherche du delta minimal (pas de 0,01) tel que la moyenne
            // recalculée affiche exactement 10,000 (round à 3 décimales).
            let trouve = false;
            for (let d1000 = 1; d1000 <= 20000 && !trouve; d1000++) {
              const candidate = Math.round((noteMin + d1000 / 1000) * 1000) / 1000;
              if (candidate > 20) break;
              let somC2 = 0, somN2 = 0;
              idxNotes.forEach((i) => {
                const c = Number(exams[i].coef_mcc) || 1;
                const v = (i === idxMin) ? candidate : Number(exams[i].note_recalc);
                somC2 += c;
                somN2 += v * c;
              });
              if (somC2 > 0 && Math.round((somN2 / somC2) * 1000) / 1000 >= 10) {
                exams[idxMin].note_recalc = candidate;
                exams[idxMin]._simulee = 'note';
                exams[idxMin].statut_pv = 'note';
                modifiees.push({ examIdx: idxMin, libelle: exams[idxMin].libelle, action: 'validerUe', valeur: candidate });
                trouve = true;
              }
            }
            // Si aucun delta ne suffit (plafond 20 atteint) : rien n'est modifié.
          }
        }
      }

      // Recalcul OBLIGATOIRE des notes effectives après « valider UE » :
      // sans ce bloc, la moyenne finale utiliserait l'ancienne liste `notes`
      // (note non relevée) alors que `exams` porte déjà la valeur modifiée.
      if (modifiees.some((m) => m.action === 'validerUe')) {
        notes.length = 0;
        for (const ex of exams) {
          const st = (ex._simulee !== undefined ? ex._simulee : String(ex.statut_pv || '')).toUpperCase();
          if (st === 'NOTE') {
            notes.push({ coef: Number(ex.coef_mcc) || 1, note: Number(ex.note_recalc) });
          } else if (st === 'ABI' && String(ex.type || '').toUpperCase() === 'SC') {
            notes.push({ coef: Number(ex.coef_mcc) || 1, note: 0 });
          }
          // ABJ / DIS / ABI sur AC / vide : exclues (pas de note).
        }
      }

      // Note unique résiduale → DEF.
      if (notes.length === 1) {
        out.ues.push({ moyenne: null, statut: 'DEF', defaut: true, ueDef: true, simulee: true, modifiees: modifiees });
        semDef = true; ueManquantes++;
        continue;
      }

      // Moyenne pondérée.
      const somCUe = notes.reduce((a, n) => a + n.coef, 0);
      const somNUe = notes.reduce((a, n) => a + n.note * n.coef, 0);
      const moy = somCUe > 0 ? somNUe / somCUe : null;
      const moyAffichee = moy !== null ? Math.round(moy * 1000) / 1000 : null;
      out.ues.push({ moyenne: moy, statut: moyAffichee !== null && moyAffichee >= 10 ? 'ACQ' : 'report', defaut: false, ueDef: false, ects: ects, simulee: true, modifiees: modifiees });
      somC += ects;
      somN += (moy || 0) * ects;
    }

    if (semDef) {
      out.semestre = { statut: 'DEF', moyenne: null };
    } else if (somC > 0 && ueManquantes === 0) {
      const m = somN / somC;
      const mAffiche = Math.round(m * 1000) / 1000;
      out.semestre = { statut: mAffiche >= 10 ? 'ACQ' : 'report', moyenne: m };
    } else {
      out.semestre = { statut: null, moyenne: null };
    }
    return out;
  }
  window.simulateStudent = simulateStudent;
  window.setSimu = setSimu;
  window.clearSimu = clearSimu;
  window.simuAt = simuAt;

  function openStudent(id, nom, prenom) {
    try {
      openStudentInner(id, nom, prenom);
    } catch (err) {
      alert('Erreur lors de l\'ouverture de la fiche : ' + (err && err.message ? err.message : String(err)) +
        '\n\nDétail : ' + (err && err.stack ? String(err.stack).split('\n').slice(0, 3).join(' | ') : ''));
      throw err;
    }
  }

  function openStudentInner(id, nom, prenom) {
    const students = DATA.students || [];
    const s = students.find((x) => x.id === id) ||
      students.find((x) => x.nom === nom && x.prenom === prenom);
    if (!s) { alert('Étudiant introuvable dans les données de l\'analyse.'); return; }

    const sem = s.sem || {};
    const info = Object.keys(s.info || {}).map((k) =>
      '<span>' + esc(k) + ' : <b>' + esc(s.info[k] || '—') + '</b></span>').join('');

    const bad = problemUeCodes(s.id);
    const sIdx = DATA.students.indexOf(s);
    let rc = recalculAt(sIdx);
    let rcUes = (rc && Array.isArray(rc.ues)) ? rc.ues : [];
    if (notesMode === 'recalc' && rcUes.length !== DATA.ues.length) {
      console.warn('recalculs désynchronisé pour l\'étudiant', s.id,
        '— ues:', DATA.ues.length, 'rcUes:', rcUes.length,
        '— recalculs.length:', (DATA.recalculs || []).length,
        '— students.length:', DATA.students.length);
      if (rcUes.length === 0) {
        rcUes = DATA.ues.map(() => null);
      }
    }

    // Patch B2 : si des simulations existent pour cet étudiant, on recalcule
    // tout et la fiche affiche les valeurs simulées (marqueurs « (sim) »).
    const aSimu = !!(notesMode === 'recalc' && rc && simuOverrides[sIdx] &&
      Object.keys(simuOverrides[sIdx]).length > 0);
    const sim = aSimu ? simulateStudent(sIdx) : null;

    const ueRows = DATA.ues.map((ue, i) => {
      const u = (s.ues || [])[i];
      if (!u) return '';
      const isBad = bad.has(ue.code);
      const prev = u.sessionPrecedente ? ' <span class="badge b-PREV">session préc.</span>' : '';
      const note = u.note !== null && u.note !== undefined ? fmt(u.note, 3) : badge(u.noteRaw);
      const name = (ue.name && ue.name.trim() !== '' && ue.name !== ue.code) ? ue.name : ue.code;
      const codeLine = (name !== ue.code) ? '<br><span class="muted mono">' + esc(ue.code) + '</span>' : '';
      const exams = (u.exams || []).map((ex) => {
        const v = examValue(ex);
        return '<span title="' + esc(ex.code) + '">' + esc(ex.name || ex.code || 'Épreuve') + ' : ' + v + '</span>';
      }).join('<br>');

      let rcNoteCell = '<td class="muted">—</td>';
      let rcStatutCell = '<td class="muted">—</td>';
      const r = (notesMode === 'recalc') ? rcUes[i] : null;
      if (r) {
        // Valeurs affichées : simulées si l'UE a été recalculée par le
        // simulateur, sinon valeurs serveur.
        const su = (sim && sim.ues[i] && sim.ues[i].simulee) ? sim.ues[i] : null;
        const moyEff = su ? su.moyenne : (r.moyenne !== null && r.moyenne !== undefined ? r.moyenne : null);
        const statEff = su ? su.statut : r.statut;

        const moyNum = (moyEff !== null && moyEff !== undefined && !isNaN(Number(moyEff))) ? Number(moyEff) : null;
        const moyPvNum = (u.note !== null && u.note !== undefined) ? Number(u.note) : null;
        const bothKnown = moyPvNum !== null && moyNum !== null && !isNaN(moyPvNum) && !isNaN(moyNum);
        const moyChanged = bothKnown ? Math.abs(moyPvNum - moyNum) > 0.0005 : false;
        const moy = (moyEff !== null && moyEff !== undefined) ? fmt(moyEff, 3) : (statEff ? badge(statEff) : '—');
        const moyPv = (u.note !== null && u.note !== undefined) ? fmt(u.note, 3)
          : (u.noteRaw ? String(u.noteRaw) : '—');
        const moyCls = bothKnown ? (moyChanged ? 'recalc-diff' : 'recalc-same') : '';
        const simTag = su ? ' <span class="muted" title="Valeur simulée (simulation jury)">(sim)</span>' : '';
        rcNoteCell = '<td class="' + moyCls + '" title="Note UE dans le PV : ' + esc(moyPv) + '">' + moy + simTag + '</td>';
        const statAff = su ? (su.statut === 'report' ? 'NACQ' : su.statut) : statEff;
        let stat = statAff ? badge(statAff) : '—';
        if (!su && r.juryDecision) stat += ' ' + badge(r.juryDecision);
        const def = su ? su.defaut : r.defaut;
        if (def) stat += ' <span class="muted" title="UE en défaut par règle">défaut</span>';
        const ovUe = simuAt(sIdx, i);
        const exDetail = (r.examens || []).filter(Boolean).map((ex, j) => {
          const ovEx = (ovUe && ovUe.examens && ovUe.examens[j]) || {};
          const coefTxt = (ex.coef_mcc !== null && ex.coef_mcc !== undefined)
            ? ' (' + esc(ex.type || '?') + '/' + fmt(ex.coef_mcc, 2).replace(/,00$/, '') + ')'
            : '';
          const simEx = (sim && sim.ues[i] && Array.isArray(sim.ues[i].modifiees))
            ? sim.ues[i].modifiees.find((m) => m.examIdx === j && m.action === 'validerUe')
            : null;
          const val = (ovEx.note !== undefined && ovEx.note !== null && ovEx.note !== '')
            ? '<b style="color:#dc2626">' + fmt(ovEx.note, 3) + ' (sim)</b>'
            : (ovEx.mention && ovEx.mention !== '')
              ? '<b style="color:#dc2626">' + esc(ovEx.mention) + ' (sim)</b>'
              : simEx
                ? '<b style="color:#dc2626">' + fmt(simEx.valeur, 3) + ' (sim)</b>'
                : (ex.note_recalc !== null && ex.note_recalc !== undefined)
                  ? fmt(ex.note_recalc, 3)
                  : badge(ex.statut_pv);
          const pvSame = (ex.note_pv !== null && ex.note_pv !== undefined) &&
            (ex.note_recalc !== null && ex.note_recalc !== undefined) &&
            Math.abs(Number(ex.note_pv) - Number(ex.note_recalc)) <= 0.0005;
          const changed = !pvSame && ex.traitement && ex.traitement !== 'note';
          const noteCourante = (ovEx.note !== undefined && ovEx.note !== null && ovEx.note !== '')
            ? ovEx.note : (simEx ? simEx.valeur : (ex.note_recalc !== null && ex.note_recalc !== undefined ? ex.note_recalc : ''));
          const mentionCourante = ovEx.mention || '';
          const ctrl = '<span style="white-space:nowrap">' +
            '<select data-simu-mention="' + i + ',' + j + '" style="padding:1px 3px;font-size:11px">' +
            '<option value=""' + (mentionCourante === '' ? ' selected' : '') + '>—</option>' +
            '<option value="ABI"' + (mentionCourante === 'ABI' ? ' selected' : '') + '>ABI</option>' +
            '<option value="ABJ"' + (mentionCourante === 'ABJ' ? ' selected' : '') + '>ABJ</option>' +
            '<option value="DIS"' + (mentionCourante === 'DIS' ? ' selected' : '') + '>DIS</option>' +
            '</select> ' +
            '<input type="number" data-simu-note="' + i + ',' + j + '" step="0.25" min="0" max="20" ' +
            'value="' + esc(noteCourante) + '" placeholder="note" ' +
            'style="width:52px;padding:1px 3px;font-size:11px"></span>';
          return '<span' + (changed ? ' class="exam-changed"' : '') +
            ' title="' + esc(traitLabel(ex.traitement)) +
            (ex.appariement_statut === 'suggere' ? ' — appariement suggéré, à valider' :
              ex.appariement_statut === 'valide' ? ' — appariement validé' : '') + '">' +
            esc(ex.libelle || '?') + coefTxt + ' : ' + val + ' ' + ctrl +
            '</span>';
        }).join('<br>');
        const validerUeCtrl = '<label style="display:inline-block;margin-top:4px;font-size:11.5px">' +
          '<input type="checkbox" data-simu-valider="' + i + '"' + (ovUe && ovUe.validerUe ? ' checked' : '') + '> valider UE</label>';
        rcStatutCell = '<td class="exams-cell">' + stat +
          (exDetail ? '<br>' + exDetail : '') +
          '<br>' + validerUeCtrl + '</td>';
      }

      return '<tr' + (isBad ? ' class="ue-problem"' : '') + '>' +
        '<td>' + esc(name) + prev + codeLine + '</td>' +
        '<td>' + note + '</td>' +
        '<td>' + badge(u.resultat) + '</td>' +
        rcNoteCell +
        rcStatutCell +
        '<td>' + (u.credits !== null && u.credits !== undefined ? fmt(u.credits) : '—') + '</td>' +
        '<td>' + (u.anSession ? esc(u.anSession) : '—') + '</td>' +
        '<td class="exams-cell">' + (exams || '<span class="muted">—</span>') + '</td>' +
        '</tr>';
    }).join('');

    let rcBanner = '';
    if (rc && notesMode === 'recalc') {
      let nbModif = 0, nbSugg = 0;
      const jury = [];
      const warns = [];
      for (let k = 0; k < rcUes.length; k++) {
        const r = rcUes[k];
        if (!r) continue;
        const uK = (s.ues || [])[k] || {};
        const moyPvN = (uK.note !== null && uK.note !== undefined) ? Number(uK.note) : null;
        const moyRN = (r.moyenne !== null && r.moyenne !== undefined) ? Number(r.moyenne) : null;
        const moyChg = (moyPvN !== null && moyRN !== null && !isNaN(moyPvN) && !isNaN(moyRN))
          ? Math.abs(moyPvN - moyRN) > 0.0005 : false;
        const statChg = r.statut && sem.resultat && String(r.statut).toUpperCase() !== String(sem.resultat).toUpperCase();
        if (moyChg || statChg || r.defaut) nbModif++;
        if (r.juryDecision) jury.push('<span class="badge b-JURY_VALIDE">' + esc(r.juryDecision) + '</span>');
        for (const ex of (r.examens || [])) {
          if (ex && ex.appariement_statut === 'suggere') nbSugg++;
        }
        for (const w of (r.avertissements || [])) warns.push(esc(w));
      }
      // Ligne « simulation active » dans le bandeau (patch B2).
      const simLine = (sim && sim.semestre)
        ? '<br><b>Simulation jury active</b> — semestre simulé : ' +
        (sim.semestre.statut ? badge(sim.semestre.statut === 'report' ? 'AJ' : sim.semestre.statut) : '—') +
        ((sim.semestre.moyenne !== null && sim.semestre.moyenne !== undefined)
          ? ' · moyenne ' + fmt(sim.semestre.moyenne, 3) : '')
        : '';
      rcBanner = '<div class="warn" style="border-radius:10px;margin:8px 0">' +
        '<b>Recalcul MCC</b> — ' + nbModif + ' UE affectée(s) par les règles ABI/ABJ/DIS · ' +
        nbSugg + ' épreuve(s) appairée(s) automatiquement (suggestion à valider par le jury)' +
        (jury.length ? '<br>Décisions jury : ' + jury.join(' ') : '') +
        (warns.length ? '<br><span class="muted">Avertissements : ' + warns.join(' · ') + '</span>' : '') +
        simLine +
        '</div>' +
        ((simuOverrides[sIdx] && Object.keys(simuOverrides[sIdx]).length > 0)
          ? '<div style="margin:4px 0;text-align:right"><button class="btn small ghost" id="simuReset" title="N\'annule que les simulations de cet étudiant">Réinitialiser la simulation de cet étudiant</button></div>'
          : '');
    }

    const showRc = !!(rc) && notesMode === 'recalc';
    const rcHeader = showRc
      ? '<th title="Moyenne recalculée (infobulle : moyenne PV)">Moy. recalc.</th><th>Statut / épreuves recalc.</th>'
      : '<th style="display:none"></th><th style="display:none"></th>';

    document.getElementById('modalContent').innerHTML =
      '<h2>' + esc(s.prenom) + ' ' + esc(s.nom) + ' ' + badge(sim && sim.semestre && sim.semestre.statut ? (sim.semestre.statut === 'report' ? 'AJ' : sim.semestre.statut) : sem.resultat) +
      (s.isRedoublant ? ' <span class="badge b-RED">Redoublant</span>' : '') + '</h2>' +
      '<div class="student-info">' +
      '<span>N°Etu : <b class="mono">' + esc(s.id) + '</b></span>' +
      info +
      '<span>Note sem. : <b>' + fmt(sem.note, 3) + '</b></span>' +
      (sem.ptjury !== null && sem.ptjury !== undefined ? '<span>PtJury/20 : <b>' + fmt(sem.ptjury) + '</b></span>' : '') +
      (sem.credits !== null && sem.credits !== undefined ? '<span>Crédits : <b>' + fmt(sem.credits) + '</b></span>' : '') +
      '</div>' +
      rcBanner +
      '<div class="toggle" id="studentNotesToggle">' + notesToggleHtml() + '</div>' +
      '<table class="student-table"><thead><tr><th>Matière</th><th>Note (PV)</th><th>Résultat</th>' +
      rcHeader + '<th>Crédits</th><th>An/Session</th><th>Épreuves</th></tr></thead><tbody>' + ueRows + '</tbody></table>' +
      '<p class="muted">Les éléments marqués « session préc. » ont été obtenus à une session antérieure ' +
      '(colonne An/Session remplie ou note/résultat souligné) — cf. la légende du fichier.</p>';
    document.getElementById('modal').classList.remove('hidden');

    initNotesToggle(() => openStudent(id, nom, prenom));

    // Branchement des champs de simulation : chaque modification enregistre
    // l'override puis recharge la fiche (le recalcul en direct s'affiche).
    const modalEl = document.getElementById('modalContent');
    modalEl.querySelectorAll('[data-simu-mention]').forEach((sel) => {
      sel.addEventListener('change', () => {
        const parts = sel.dataset.simuMention.split(',').map(Number);
        const i = parts[0], j = parts[1];
        const ov = simuAt(sIdx, i) || {};
        ov.examens = ov.examens || {};
        ov.examens[j] = sel.value ? { mention: sel.value } : {};
        setSimu(sIdx, i, ov);
        openStudent(id, nom, prenom);
      });
    });
    modalEl.querySelectorAll('[data-simu-note]').forEach((inp) => {
      inp.addEventListener('change', () => {
        const parts = inp.dataset.simuNote.split(',').map(Number);
        const i = parts[0], j = parts[1];
        const v = inp.value.trim();
        const ov = simuAt(sIdx, i) || {};
        ov.examens = ov.examens || {};
        ov.examens[j] = v === '' ? {} : { note: Number(v) };
        setSimu(sIdx, i, ov);
        openStudent(id, nom, prenom);
      });
    });
    modalEl.querySelectorAll('[data-simu-valider]').forEach((chk) => {
      chk.addEventListener('change', () => {
        const i = Number(chk.dataset.simuValider);
        setSimu(sIdx, i, { validerUe: chk.checked });
        openStudent(id, nom, prenom);
      });
    });
    const simuResetBtn = document.getElementById('simuReset');
    if (simuResetBtn) {
      simuResetBtn.addEventListener('click', () => {
        clearSimu(sIdx);
        openStudent(id, nom, prenom);
      });
    }
  }

  function initSearch() {
    const input = document.getElementById('studentSearch');
    const box = document.getElementById('searchResults');
    if (!input || !box) return;

    const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

    function close() {
      box.classList.add('hidden');
      box.innerHTML = '';
    }

    function render() {
      if (!DATA) return;
      const q = norm(input.value.trim());
      if (!q) { close(); return; }
      const students = DATA.students || [];
      const matches = [];
      for (const s of students) {
        if (norm(s.nom).includes(q) || norm(s.prenom).includes(q) || norm(s.id).includes(q)) {
          matches.push(s);
          if (matches.length >= 20) break;
        }
      }
      if (!matches.length) {
        box.innerHTML = '<div class="empty">Aucun étudiant trouvé.</div>';
      } else {
        box.innerHTML = matches.map((s, i) =>
          '<div class="item" data-i="' + i + '"><span>' + esc(s.prenom) + ' ' + esc(s.nom) + '</span><span class="id">' + esc(s.id) + '</span></div>'
        ).join('');
        box.querySelectorAll('.item').forEach((el) => {
          el.addEventListener('click', () => {
            const s = matches[Number(el.dataset.i)];
            openStudent(s.id, s.nom, s.prenom);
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
      if (e.key === 'Enter') {
        const first = box.querySelector('.item');
        if (first) first.click();
      }
    });
    document.addEventListener('click', (e) => {
      if (!e.target.closest('.search')) close();
    });
  }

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
      recolor();
      modal.classList.add('hidden');
    });

    document.getElementById('thReset').addEventListener('click', () => {
      THRESH = { acqLow: 40, acqHigh: 80, sigma: 3 };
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

  function exportReferentiel() {
    if (!hasRecalcul()) {
      alert('Aucun recalcul disponible : impossible d\'exporter un référentiel.');
      return;
    }

    const referentiel = {
      version: 2,
      cohorte: {
        parcours: DATA.meta.fileNameParsed?.parcours || 'INCONNU',
        semestre: DATA.meta.fileNameParsed?.semestre || 'S?',
        annee: DATA.meta.objetParsed?.annee || new Date().getFullYear() + '/' + (new Date().getFullYear() + 1)
      },
      genereLe: new Date().toISOString(),
      ues: {}
    };

    const firstStudent = (DATA.students || [])[0];
    if (!firstStudent || !firstStudent.ues) {
      alert('Données students manquantes.');
      return;
    }

    firstStudent.ues.forEach((u, i) => {
      const ue = DATA.ues[i];
      if (!ue) return;

      const rc = recalculAt(0);
      const rcUe = rc && rc.ues && rc.ues[i] ? rc.ues[i] : null;

      const ueEntry = {
        libelle: ue.name || ue.code,
        ects: u.credits || null,
        epreuves: [],
        appariements: {}
      };

      if (rcUe && rcUe.examens) {
        rcUe.examens.forEach((ex, j) => {
          if (ex.libelle) {
            ueEntry.epreuves.push({
              ref: ex.libelle,
              libelle: ex.libelle,
              type: ex.type || '',
              coef: ex.coef_mcc || null,
              origine: 'mcc'
            });
          }
        });
      }

      if (rcUe && rcUe.examens) {
        rcUe.examens.forEach((ex, j) => {
          if (ex.appariement_statut === 'valide' || ex.appariement_statut === 'auto') {
            const uEtu = (DATA.students || [])[0];
            const exPv = uEtu && uEtu.ues && uEtu.ues[i] && uEtu.ues[i].exams ? uEtu.ues[i].exams[j] : null;
            if (exPv && exPv.name) {
              ueEntry.appariements[exPv.name] = {
                epreuve: ex.libelle,
                statut: 'valide',
                noteJury: ''
              };
            }
          }
        });
      }

      if (ueEntry.epreuves.length > 0) {
        referentiel.ues[ue.code] = ueEntry;
      }
    });

    const blob = new Blob([JSON.stringify(referentiel, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'appariements_' + (DATA.meta.fileNameParsed?.parcours || 'inconnu') +
      '_' + (DATA.meta.fileNameParsed?.semestre || 'S?') +
      '_' + new Date().toISOString().split('T')[0] + '.json';
    a.click();
    URL.revokeObjectURL(url);
  }

  function init() {
    if (!window.Chart) {
      document.getElementById('main').innerHTML =
        '<div class="warn" style="border-radius:10px;margin:0">⚠ <b>Chart.js introuvable</b> : ' +
        'placez le fichier <b>chart.umd.js</b> dans <b>public/assets/libs/</b> puis rechargez.</div>';
      return;
    }
    Chart.register(vlines);

    fetch('api/analyse.php?token=' + encodeURIComponent(TOKEN) + (GROUP !== null ? '&g=' + GROUP : ''))
      .then((r) => r.json())
      .then((j) => {
        if (!j.ok) throw new Error(j.error || 'Erreur inattendue du serveur.');
        DATA = j.data;
        if (new URLSearchParams(window.location.search).has('debug')) {
          window.APO_DATA = DATA;
          window.APO_SIMU = { get: () => simuOverrides, save: saveSimuOverrides };
        }
        MULTI = j.multi || null;
        _recalcAgg = null;
        renderOverview();
        initSearch();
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

  // Exposer les fonctions nécessaires globalement pour les onclick HTML
  window.exportReferentielAvecCorrections = exportReferentielAvecCorrections;
  window.validerAppariement = validerAppariement;
  window.corrigerAppariement = corrigerAppariement;

  window.updateManualData = function (ueCode, examLibelle, field, value) {
    if (!manualAppariementsData[ueCode]) manualAppariementsData[ueCode] = {};
    if (!manualAppariementsData[ueCode][examLibelle]) manualAppariementsData[ueCode][examLibelle] = {};

    if (field === 'type') {
      manualAppariementsData[ueCode][examLibelle].type = value;
    } else if (field === 'coef') {
      const coef = parseFloat(value);
      if (!isNaN(coef)) {
        manualAppariementsData[ueCode][examLibelle].coef = coef;
      }
    }
    console.log('manualAppariementsData mis à jour:', manualAppariementsData);
  };

  window.remplirToutGlobal = function () {
    const typeDefaut = document.getElementById('global-defaut-type')?.value;
    const coefDefaut = parseFloat(document.getElementById('global-defaut-coef')?.value);

    if (!typeDefaut && isNaN(coefDefaut)) {
      alert('Veuillez choisir un type et/ou un coefficient par défaut.');
      return;
    }

    const students = DATA.students || [];

    DATA.ues.forEach((ue, ueIdx) => {
      // Trouver le premier étudiant qui a cette UE
      for (let s = 0; s < students.length; s++) {
        const u = (students[s].ues || [])[ueIdx];
        if (!u) continue;
        const hasNotes = (u.exams || []).some((ex) => String(ex.raw ?? '').trim() !== '');
        if (!hasNotes) continue;

        // Remplir pour toutes les épreuves
        (u.exams || []).forEach(ex => {
          const libelle = ex.name || ex.code;
          if (!libelle) return;
          if (typeDefaut) updateManualData(ue.code, libelle, 'type', typeDefaut);
          if (!isNaN(coefDefaut)) updateManualData(ue.code, libelle, 'coef', coefDefaut);
        });
        break;
      }
    });

    renderOverview();
  };

  init();
})();