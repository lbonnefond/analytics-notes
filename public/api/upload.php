<?php
declare(strict_types=1);
use AnalyticsNotes\ApofileParser;
use AnalyticsNotes\RedoublantsLoader;
use AnalyticsNotes\MccParser;
require __DIR__ . '/../../vendor/autoload.php';
header('Content-Type: application/json; charset=utf-8');
function fail(string $message, int $code = 400): void
{
    http_response_code($code);
    echo json_encode(['ok' => false, 'error' => $message], JSON_UNESCAPED_UNICODE);
    exit;
}
if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    fail('Méthode non autorisée.', 405);
}
$file = $_FILES['apofile'] ?? null;
if ($file === null) {
    fail('Aucun fichier reçu (champ « apofile »).');
}
if (($file['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_OK) {
    $messages = [
        UPLOAD_ERR_INI_SIZE => 'Fichier trop volumineux (limite upload_max_filesize).',
        UPLOAD_ERR_FORM_SIZE => 'Fichier trop volumineux (limite de formulaire).',
        UPLOAD_ERR_PARTIAL => 'Fichier partiellement téléversé.',
        UPLOAD_ERR_NO_TMP => 'Aucun dossier temporaire disponible.',
        UPLOAD_ERR_CANT_WRITE => 'Écriture du fichier temporaire impossible.',
    ];
    fail($messages[$file['error']] ?? 'Erreur de téléversement inconnue (code ' . ($file['error'] ?? '?') . ').');
}
$orig = basename((string) ($file['name'] ?? 'apofile.xlsx'));
if (strtolower(pathinfo($orig, PATHINFO_EXTENSION)) !== 'xlsx') {
    fail('Format non supporté : seul .xlsx est accepté pour le relevé de notes.');
}
$storage = dirname(__DIR__, 2) . '/storage';
if (!is_dir($storage) && !mkdir($storage, 0775, true)) {
    fail('Impossible de créer le dossier storage/.');
}
$token = bin2hex(random_bytes(16));
$tmp = $storage . '/' . $token . '.xlsx';
if (!move_uploaded_file($file['tmp_name'], $tmp)) {
    fail('Impossible de déplacer le fichier téléversé.');
}
try {
    [$redouIds, $redouSource] = loadRedoublants($storage);

    // NOUVEAU : référentiel d'appariement optionnel (export d'une session antérieure).
    $referentielWarnings = [];
    $referentiel = loadReferentiel($storage, $token, $referentielWarnings);

    $mccWarnings = [];
    $mccDocs = [];
    $warnings = $referentielWarnings;
    if ($referentiel !== []) {
        // Le référentiel PRIME sur le MCC (règle validée 2026-12-25).
        $warnings[] = 'Recalcul via référentiel d\'appariement (session antérieure) — MCC ignoré.';
    } else {
        $mccDocs = loadMccDocs($storage, $token, $mccWarnings);
        $warnings = array_merge($warnings, $mccWarnings);
    }

    $analysis = ApofileParser::fromFile($tmp, $orig)->analyze($redouIds, $mccDocs, $referentiel);
    $analysis['warnings'] = array_merge($analysis['warnings'], $warnings);

    if ($redouSource !== null) {
        $analysis['meta']['redoublantSource'] = $redouSource;
    }
    // NOUVEAU : drapeau mode unitaire pour que le front affiche la section
    // « Validation des appariements » aussi hors mode multi-parcours.
    $analysis['meta']['multi'] = false;
} catch (Throwable $e) {
    @unlink($tmp);
    fail('Lecture du fichier impossible : ' . $e->getMessage() . ' [' . basename($e->getFile()) . ':' . $e->getLine() . ']');
}
// Seule l'analyse JSON est conservée (pas de BDD), le xlsx source est supprimé.
$json = json_encode($analysis, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
if (!is_string($json)) {
    @unlink($tmp);
    fail('Encodage de l\'analyse impossible : ' . json_last_error_msg());
}
if (file_put_contents($storage . '/' . $token . '.json', $json) === false) {
    $last = error_get_last();
    fail('Écriture de l\'analyse dans storage/ impossible. '
        . ($last ? 'Dernière erreur PHP : ' . $last['message'] : 'Vérifiez les droits d\'écriture du dossier storage/.'));
}
@unlink($tmp);
cleanStorage($storage, 24 * 3600);
echo json_encode([
    'ok' => true,
    'token' => $token,
    'meta' => $analysis['meta'],
    'warnings' => $analysis['warnings'],
], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
function loadRedoublants(string $storage): array
{
    $f = $_FILES['redoufile'] ?? null;
    if ($f !== null && ($f['error'] ?? UPLOAD_ERR_NO_FILE) === UPLOAD_ERR_OK) {
        $name = basename((string) $f['name']);
        $ext = strtolower(pathinfo($name, PATHINFO_EXTENSION));
        if (!in_array($ext, ['xlsx', 'xls', 'csv'], true)) {
            throw new \RuntimeException('Fichier redoublants : format non supporté (.xlsx, .xls ou .csv).');
        }
        $tmpR = $storage . '/redou_' . bin2hex(random_bytes(6)) . '.' . $ext;
        if (!move_uploaded_file($f['tmp_name'], $tmpR)) {
            throw new \RuntimeException('Fichier redoublants : déplacement du fichier temporaire impossible.');
        }
        try {
            $ids = RedoublantsLoader::load($tmpR, $name);
        } finally {
            @unlink($tmpR);
        }
        if ($ids === []) {
            throw new \RuntimeException('Fichier redoublants : aucun identifiant trouvé.');
        }
        return [$ids, $name];
    }
    $manual = (string) ($_POST['redoublants'] ?? '');
    if (trim($manual) !== '') {
        $ids = array_values(array_unique(array_filter(
            array_map('trim', preg_split('/[\s,;]+/', $manual)),
            static fn(string $s): bool => $s !== ''
        )));
        return [$ids, 'saisie manuelle'];
    }
    return [[], null];
}
/**
 * Téléverse et parse les fichiers MCC optionnels (champ mccFiles[]).
 * Les avertissements non bloquants (garde-fous Σcoef = ECTS, fichiers
 * illisibles) sont collectés par référence, jamais fatals.
 *
 * @param string[] &$mccWarnings
 * @return \AnalyticsNotes\MccDocument[]
 */
function loadMccDocs(string $storage, string $token, array &$mccWarnings): array
{
    $docs = [];
    $mccWarnings = [];
    if (empty($_FILES['mccFiles']) || !is_array($_FILES['mccFiles']['name'] ?? null)) {
        return $docs;
    }
    $parser = new MccParser();
    foreach ($_FILES['mccFiles']['name'] as $i => $name) {
        $name = basename((string) $name);
        $err = (int) ($_FILES['mccFiles']['error'][$i] ?? UPLOAD_ERR_NO_FILE);
        if ($err !== UPLOAD_ERR_OK) {
            $mccWarnings[] = 'MCC « ' . $name . ' » : téléversement impossible (code ' . $err . ').';
            continue;
        }
        $ext = strtolower(pathinfo($name, PATHINFO_EXTENSION));
        if (!in_array($ext, ['xls', 'xlsx'], true)) {
            $mccWarnings[] = 'MCC « ' . $name . ' » : format non supporté (.xls ou .xlsx).';
            continue;
        }
        $tmpM = $storage . '/mcc_' . $token . '_' . $i . '.' . $ext;
        if (!move_uploaded_file($_FILES['mccFiles']['tmp_name'][$i], $tmpM)) {
            $mccWarnings[] = 'MCC « ' . $name . ' » : déplacement du fichier temporaire impossible.';
            continue;
        }
        try {
            $doc = $parser->parseFile($tmpM);
        } catch (Throwable $e) {
            @unlink($tmpM);
            $mccWarnings[] = 'MCC « ' . $name . ' » : lecture impossible — ' . $e->getMessage();
            continue;
        }
        @unlink($tmpM);
        if ($doc->ues === []) {
            $mccWarnings[] = 'MCC « ' . $name . ' » : aucune UE détectée — ignoré.';
            continue;
        }
        foreach ($doc->warnings as $w) {
            $mccWarnings[] = 'MCC « ' . $name . ' » : ' . $w;
        }
        $docs[] = $doc;
    }
    return $docs;
}
/**
 * NOUVEAU : charge et fusionne un ou plusieurs référentiels d'appariement (JSON v2).
 * Identique à loadReferentiel() d'upload_multi.php (fusion par code UE, pas de
 * « seul le premier est utilisé »).
 *
 * @param string[] &$warnings
 * @return array<string, mixed>
 */
function loadReferentiel(string $storage, string $token, array &$warnings): array
{
    $f = $_FILES['appariementsFiles'] ?? null;
    if ($f === null || !is_array($f) || empty($f['name'])) {
        return []; // pas de référentiel : comportement historique
    }

    $referentiel = [];
    $names = $f['name'];
    foreach ($names as $i => $name) {
        if (($f['error'][$i] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_OK) {
            $warnings[] = 'Fichier appariements « ' . basename((string) $name) . ' » : erreur de téléversement — ignoré.';
            continue;
        }
        $ext = strtolower(pathinfo($name, PATHINFO_EXTENSION));
        if ($ext !== 'json') {
            $warnings[] = 'Fichier appariements « ' . basename((string) $name) . ' » : seul .json est accepté — ignoré.';
            continue;
        }

        $tmp = $storage . '/' . $token . '_appariements_' . $i . '.upload';
        if (!move_uploaded_file($f['tmp_name'][$i], $tmp)) {
            $warnings[] = 'Fichier appariements « ' . basename((string) $name) . ' » : déplacement impossible — ignoré.';
            continue;
        }

        try {
            $content = file_get_contents($tmp);
            if ($content === false) {
                $warnings[] = 'Fichier appariements « ' . basename((string) $name) . ' » : lecture impossible — ignoré.';
                continue;
            }
            $data = json_decode($content, true, 512, JSON_THROW_ON_ERROR);
            if (!is_array($data) || !isset($data['ues']) || !is_array($data['ues'])) {
                $warnings[] = 'Fichier appariements « ' . basename((string) $name) . ' » : format JSON invalide (clé « ues » manquante) — ignoré.';
                continue;
            }
            $version = (int) ($data['version'] ?? 1);
            if ($version < 1 || $version > 2) {
                $warnings[] = 'Référentiel « ' . basename((string) $name) . ' » en version ' . $version . ' (attendu 1 ou 2) — traitement best-effort.';
            }

            if ($referentiel === []) {
                $referentiel = $data;
                continue;
            }

            // Fusion par code UE (référentiels d'autres parcours, ex. BIO + CB).
            $newUes = $data['ues'];
            foreach ($newUes as $code => $ueData) {
                if (!is_array($ueData)) {
                    continue;
                }
                $referentiel['ues'][(string) $code] = $ueData;
            }
            if ($version > (int) ($referentiel['version'] ?? 1)) {
                $referentiel['version'] = $version;
            }
        } catch (\JsonException $e) {
            $warnings[] = 'Fichier appariements « ' . basename((string) $name) . ' » : JSON invalide (' . $e->getMessage() . ') — ignoré.';
        } catch (\Throwable $e) {
            $warnings[] = 'Fichier appariements « ' . basename((string) $name) . ' » : ' . $e->getMessage() . ' — ignoré.';
        } finally {
            @unlink($tmp);
        }
    }

    if (count($names) > 1) {
        $warnings[] = count($names) . ' référentiels d\'appariement fusionnés (' . count($referentiel['ues'] ?? []) . ' codes UE au total).';
    }

    return $referentiel;
}
function cleanStorage(string $dir, int $maxAgeSec): void
{
    foreach (glob($dir . '/*.json') ?: [] as $f) {
        if (is_file($f) && (time() - filemtime($f)) > $maxAgeSec) {
            @unlink($f);
        }
    }
}