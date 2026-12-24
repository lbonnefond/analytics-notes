<?php
declare(strict_types=1);

namespace AnalyticsNotes;

class MccEpreuve
{
    public string $libelle = '';
    public string $type = '';      // AC|SC normalisé
    public string $nature = '';    // ET|EO|QC|A
    public ?float $coef = null;
}

class MccUe
{
    public string $semestre = '';          // 'S3'|'S4'
    public string $code = '';
    public string $nature = '';            // UE|EC|Matière
    public string $libelle = '';
    public ?float $ects = null;
    public bool $options = false;          // 'Choisir 1 élément(s)'
    /** @var MccEpreuve[] */
    public array $examens = [];
}

class MccDocument
{
    /** @var MccUe[] */
    public array $ues = [];
    public string $semestre = '';   // 'S3' | 'S4' — semestre majoritaire du fichier
    /** @var string[] */
    public array $warnings = [];
}

class MccParser
{
    private const KINDS = ['UE', 'EC', 'Matière'];

    /** Point d'entrée : téléverse ou chemin serveur. */
    public function parseFile(string $path): MccDocument
    {
        $head = (string) file_get_contents($path, false, null, 0, 512);
        if (stripos($head, '<html') !== false || ltrim($head)[0] ?? '' === '<') {
            return $this->parseHtml($path);   // export portail (.xls = HTML)
        }
        return $this->parseSpreadsheet($path); // vrai xlsx/xls via PhpSpreadsheet
    }

    // ---------- Backend HTML (format réel de production) ----------

    private function parseHtml(string $path): MccDocument
    {
        $doc = new \DOMDocument();
        $prev = libxml_use_internal_errors(true);
        $html = (string) file_get_contents($path);
        $doc->loadHTML(
            mb_encode_numericentity($html, [0x80, 0x10FFFF, 0, 0], 'UTF-8'),
            LIBXML_NOERROR | LIBXML_NOWARNING
        );
        libxml_use_internal_errors($prev);
        libxml_clear_errors();

        $rows = [];
        foreach ($doc->getElementsByTagName('tr') as $tr) {
            $cells = [];
            foreach ($tr->getElementsByTagName('td') as $td) {
                $cells[] = trim(preg_replace('/\s+/u', ' ', $td->textContent));
            }
            if ($cells) {
                $rows[] = $cells;
            }
        }
        return $this->parseRows($rows);
    }

    // ---------- Backend PhpSpreadsheet (fallback vrai xlsx) ----------

    private function parseSpreadsheet(string $path): MccDocument
    {
        $sheet = (\PhpOffice\PhpSpreadsheet\IOFactory::load($path))
            ->getActiveSheet();
        $rows = [];
        foreach ($sheet->toArray(null, true, false, false) as $row) {
            $cells = array_map(
                static fn($v) => trim(preg_replace('/\s+/u', ' ', (string) $v)),
                $row
            );
            if (array_filter($cells, static fn($c) => $c !== '')) {
                $rows[] = $cells;
            }
        }
        return $this->parseRows($rows);
    }

    // ---------- Noyau commun (validé sur mcc-2026-07-02) ----------

    private function parseRows(array $rows): MccDocument
    {
        $doc = new MccDocument();
        $cur = null;
        $curSem = null;

        foreach ($rows as $row) {
            $c0 = $row[0] ?? '';

            if (str_starts_with($c0, 'Semestre')) {
                $curSem = 'S' . substr($c0, strlen('Semestre '), 1); // S3 / S4
                $cur = null;
                continue;
            }
            if (str_starts_with($c0, 'Légende')) {
                break;
            }

            // Nouvelle ELP (UE / EC / Matière) — attention : cette même ligne
            // peut DÉJÀ contenir la première épreuve (cellules fusionnées).
            if (
                count($row) > 2 && in_array($row[1], self::KINDS, true)
                && $curSem !== null
            ) {
                $cur = new MccUe();
                $cur->semestre = $curSem;
                $cur->code = $c0;
                $cur->nature = $row[1];
                $cur->libelle = $row[2];
                $cur->ects = $this->parseCoef($row[3] ?? '');
                $doc->ues[] = $cur;
            }

            if (str_contains($row[1] ?? '', 'Choisir')) {
                if ($cur !== null) {
                    $cur->options = true;
                }
                continue;
            }

            // Épreuve : ancre = cellule dont le texte contient AC|SC en mot entier
            // (tolère « 1 SC » → SC). Libellé = cellule précédente, nature = +1, coef = +3.
            foreach ($row as $i => $cell) {
                $type = $this->normalizeType($cell);
                if ($type !== null && $i > 0) {
                    $libelle = $row[$i - 1] ?? '';
                    if ($cur !== null && $libelle !== '') {
                        $ep = new MccEpreuve();
                        $ep->libelle = $libelle;
                        $ep->type = $type;
                        $ep->nature = $row[$i + 1] ?? '';
                        $ep->coef = $this->parseCoef($row[$i + 3] ?? '');
                        $cur->examens[] = $ep;
                    }
                    break; // une seule épreuve par ligne dans ce format
                }
            }
        }

        $this->checkCoherences($doc);
        // Semestre majoritaire du document (un MCC contient les 2 semestres ;
        // on retient le premier rencontré, qui est le semestre 3 en pratique).
        $compte = [];
        foreach ($doc->ues as $u) {
            $compte[$u->semestre] = ($compte[$u->semestre] ?? 0) + 1;
        }
        arsort($compte);
        $doc->semestre = (string) array_key_first($compte);
        return $doc;
    }

    public function normalizeType(string $cell): ?string
    {
        return preg_match('/\b(AC|SC)\b/i', $cell, $m) ? $m[1] : null;
    }

    private function parseCoef(string $s): ?float
    {
        $s = str_replace(',', '.', trim($s));
        return is_numeric($s) ? (float) $s : null;
    }

    /** Garde-fou : Σ coefficients des épreuves d'une UE = ses ECTS. */
    private function checkCoherences(MccDocument $doc): void
    {
        foreach ($doc->ues as $ue) {
            if ($ue->ects === null || $ue->examens === []) {
                continue;
            }
            $sum = array_sum(array_map(
                static fn(MccEpreuve $e) => $e->coef ?? 0.0,
                $ue->examens
            ));
            if (abs($sum - $ue->ects) > 1e-9) {
                $doc->warnings[] = sprintf(
                    '%s (%s) : Σ coefficients épreuves = %s ≠ ECTS %s',
                    $ue->code !== '' ? $ue->code : $ue->libelle,
                    $ue->semestre,
                    rtrim(rtrim(number_format($sum, 2), '0'), '.'),
                    rtrim(rtrim(number_format($ue->ects, 2), '0'), '.')
                );
            }
        }
    }
}