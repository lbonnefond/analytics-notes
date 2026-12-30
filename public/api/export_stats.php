<?php

declare(strict_types=1);

require dirname(__DIR__, 2) . '/vendor/autoload.php';

use Dompdf\Dompdf;

$token = (string) ($_GET['token'] ?? '');

$storage = dirname(__DIR__, 2) . '/storage';
$path = preg_match('/^[a-f0-9]{32}$/', $token) ? $storage . '/' . $token . '.json' : null;

if ($path === null || !is_file($path)) {
    http_response_code(404);
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode(['ok' => false, 'error' => 'Analyse introuvable ou expirée.']);
    exit;
}
$a = json_decode((string) file_get_contents($path), true);
if (!is_array($a) || isset($a['groups'])) {
    http_response_code(400);
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode(['ok' => false, 'error' => 'Export stats : analyse unitaire requise (pas multi-parcours).']);
    exit;
}

/* ---------- formatage (mêmes règles que l'affichage / les exports CSV) ---------- */

function num(?float $v, int $d = 2): string
{
    return $v === null ? '—' : number_format($v, $d, ',', ' ');
}

function pct(float $n, int $total): string
{
    return $total > 0 ? number_format($n / $total * 100, 1, ',', ' ') . ' %' : '—';
}

function esc(string $s): string
{
    return htmlspecialchars($s, ENT_QUOTES, 'UTF-8');
}

/* ---------- données source (JSON de l'analyse, mode PV final) ---------- */

$meta = $a['meta'] ?? [];
$k = $a['kpis'] ?? [];
$rep = $k['repartition'] ?? [];
$sem = $k['semNote'] ?? [];
$semAdm = $k['semNoteAdmis'] ?? [];
$effectif = (int) ($k['effectif'] ?? 0);

$fnp = $meta['fileNameParsed'] ?? [];
$obj = $meta['objetParsed'] ?? [];
$sousTitre = trim(implode(' · ', array_filter([
    $fnp['niveau'] ?? '',
    $fnp['parcours'] ?? '',
    $fnp['semestre'] ?? '',
    !empty($obj['annee']) ? 'Année ' . $obj['annee'] : '',
    !empty($obj['session']) ? 'Session ' . $obj['session'] : '',
])), ' ·');

/* ---------- histogramme semestre (PNG via GD, depuis kpis.histSem) ---------- */

$histPng = null;
$hist = $k['histSem'] ?? null;
if ($hist && isset($hist['labels'], $hist['counts']) && function_exists('imagecreatetruecolor')) {
    $labels = $hist['labels'];
    $counts = array_map('intval', $hist['counts']);
    $n = count($counts);
    $maxC = max($counts) ?: 1;

    $w = 900; $h = 280;          // dimensions de l'image
    $padL = 50; $padB = 30; $padT = 15;
    $img = imagecreatetruecolor($w, $h);
    $bg = imagecolorallocate($img, 255, 255, 255);
    $bar = imagecolorallocate($img, 59, 130, 246);     // bleu
    $axis = imagecolorallocate($img, 100, 116, 139);   // gris
    $txt = imagecolorallocate($img, 51, 65, 85);
    imagefilledrectangle($img, 0, 0, $w, $h, $bg);

    $chartW = $w - $padL - 10;
    $chartH = $h - $padT - $padB;
    $bw = (int) floor($chartW / $n) - 4;

    // Axe + graduations verticales (0, max)
    imageline($img, $padL, $padT, $padL, $h - $padB, $axis);
    imageline($img, $padL, $h - $padB, $w - 10, $h - $padB, $axis);
    imagestring($img, 2, 5, $h - $padB - 5, (string) $maxC, $txt);
    imagestring($img, 2, 5, $h - $padB - 5 - (int) ($chartH / 2), (string) (int) round($maxC / 2), $txt);

    foreach ($counts as $i => $c) {
        $bh = (int) round($c / $maxC * $chartH);
        $x = $padL + 6 + $i * ($chartW / $n);
        if ($bh > 0) {
            imagefilledrectangle($img, $x, $h - $padB - $bh, $x + $bw, $h - $padB, $bar);
        }
        // Étiquette toutes les 2 tranches pour la lisibilité
        if ($i % 2 === 0) {
            imagestring($img, 1, $x + (int) ($bw / 2) - 3, $h - $padB + 6, (string) $labels[$i], $txt);
        }
    }
    ob_start();
    imagepng($img);
    $histPng = base64_encode((string) ob_get_clean());
}

/* ---------- tableau des stats par UE ---------- */

$ueRows = '';
foreach ($a['ues'] ?? [] as $ue) {
    $s = $ue['stats'] ?? [];
    $eff = (int) ($s['effectif'] ?? 0);
    $acq = (int) ($s['acquis'] ?? 0);
    $name = (string) ($ue['name'] ?? '');
    $label = ($name !== '' && $name !== $ue['code']) ? esc($name) . '<br><span class="mono">' . esc((string) $ue['code']) . '</span>' : esc((string) $ue['code']);
    $ueRows .= '<tr>'
        . '<td>' . $label . '</td>'
        . '<td class="r">' . $eff . '</td>'
        . '<td class="r">' . $acq . '</td>'
        . '<td class="r">' . pct((float) $acq, $eff) . '</td>'
        . '<td class="r">' . num($s['mean'] ?? null) . '</td>'
        . '<td class="r">' . num($s['median'] ?? null) . '</td>'
        . '<td class="r">' . num($s['std'] ?? null) . '</td>'
        . '<td class="r">' . num($s['max'] ?? null, 3) . '</td>'
        . '<td class="r">' . num($s['min'] ?? null, 3) . '</td>'
        . '</tr>';
}

/* ---------- HTML du document ---------- */

$html = '<!doctype html><html lang="fr"><head><meta charset="utf-8"><style>
  @page { margin: 1.6cm 1.4cm; }
  body { font-family: "DejaVu Sans", sans-serif; font-size: 10px; color: #1e293b; }
  h1 { font-size: 17px; margin: 0 0 2px 0; }
  h2 { font-size: 13px; margin: 18px 0 6px 0; border-bottom: 1px solid #cbd5e1; padding-bottom: 3px; }
  .sub { color: #64748b; font-size: 10px; margin-bottom: 14px; }
  .kpis { width: 100%; border-collapse: collapse; margin-bottom: 6px; }
  .kpis td { border: 1px solid #e2e8f0; padding: 6px 8px; text-align: center; }
  .kpis .v { font-size: 14px; font-weight: bold; display: block; }
  .kpis .l { color: #64748b; font-size: 9px; }
  table.ue { width: 100%; border-collapse: collapse; }
  table.ue th { background: #f1f5f9; border: 1px solid #cbd5e1; padding: 4px 6px; font-size: 9px; text-align: left; }
  table.ue td { border: 1px solid #e2e8f0; padding: 3px 6px; }
  table.ue td.r, table.ue th.r { text-align: right; }
  .mono { font-family: "DejaVu Sans Mono", monospace; font-size: 8px; color: #64748b; }
  .footer { color: #94a3b8; font-size: 8.5px; margin-top: 14px; }
  img.hist { width: 100%; margin-top: 4px; }
</style></head><body>';

$html .= '<h1>Statistiques — ' . esc((string) ($meta['fileName'] ?? 'Analyse')) . '</h1>';
$html .= '<div class="sub">' . esc($sousTitre)
    . ' · Effectif ' . $effectif . ' étudiant(s)'
    . (isset($meta['nbUe']) ? ' · ' . (int) $meta['nbUe'] . ' UE' : '')
    . '</div>';

$html .= '<h2>Résultat du semestre</h2>';
$html .= '<table class="kpis"><tr>';
$cells = [
    ['Effectif', (string) $effectif],
    ['ADM', (int) ($rep['ADM'] ?? 0) . '<br><span class="l">' . pct((float) ($rep['ADM'] ?? 0), $effectif) . '</span>'],
    ['AJ', (int) ($rep['AJ'] ?? 0) . '<br><span class="l">' . pct((float) ($rep['AJ'] ?? 0), $effectif) . '</span>'],
    ['DEF', (int) ($rep['DEF'] ?? 0) . '<br><span class="l">' . pct((float) ($rep['DEF'] ?? 0), $effectif) . '</span>'],
    ['Moyenne sem.', num($sem['mean'] ?? null) . '<br><span class="l">n = ' . (int) ($sem['n'] ?? 0) . '</span>'],
    ['Médiane sem.', num($sem['median'] ?? null)],
    ['Écart-type', num($sem['std'] ?? null)],
    ['Moy. admis', num($semAdm['mean'] ?? null) . '<br><span class="l">n = ' . (int) ($semAdm['n'] ?? 0) . '</span>'],
];
foreach ($cells as [$lbl, $val]) {
    $html .= '<td><span class="v">' . $val . '</span><span class="l">' . esc($lbl) . '</span></td>';
}
$html .= '</tr></table>';

if ($histPng !== null) {
    $html .= '<h2>Distribution des notes du semestre</h2>';
    $html .= '<img class="hist" src="data:image/png;base64,' . $histPng . '">';
}

$html .= '<h2>Statistiques par UE</h2>';
$html .= '<table class="ue"><thead><tr>'
    . '<th>Matière</th><th class="r">Effectif</th><th class="r">Admis</th><th class="r">% ACQ</th>'
    . '<th class="r">Moyenne</th><th class="r">Médiane</th><th class="r">Écart-type</th>'
    . '<th class="r">Max</th><th class="r">Min</th>'
    . '</tr></thead><tbody>' . $ueRows . '</tbody></table>';

$html .= '<div class="footer">Document généré le ' . esc((string) date('d/m/Y à H\hi'))
    . ' — statistiques sur PV finalisés (données ApofileParser) · token ' . esc(substr($token, 0, 8)) . '…</div>';

$html .= '</body></html>';

/* ---------- rendu PDF ---------- */

$dompdf = new Dompdf([
    'defaultFont' => 'DejaVu Sans',
    'isRemoteEnabled' => false,
]);
$dompdf->loadHtml($html, 'UTF-8');
$dompdf->setPaper('A4', 'portrait');
$dompdf->render();

$base = preg_replace('/\.(xlsx|xls)$/i', '', (string) ($meta['fileName'] ?? 'analyse')) ?? 'analyse';
$base = preg_replace('/[^\w\-]+/', '_', $base);

header('Content-Type: application/pdf');
header('Content-Disposition: attachment; filename="stats_' . $base . '_' . date('Y-m-d') . '.pdf"');
echo $dompdf->output();
exit;