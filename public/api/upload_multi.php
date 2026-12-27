<?php

declare(strict_types=1);

use AnalyticsNotes\ApofileParser;
use AnalyticsNotes\GlobalAggregator;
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

$files = $_FILES['apofiles'] ?? null;
if (!is_array($files) || empty($files['name'])) {
    fail('Aucun fichier reçu (champ « apofiles »).');
}

$names = $files['name'];
if (count($names) < 2) {
    fail('Le mode multi-parcours nécessite au moins 2 fichiers.');
}

// Rattachement parcours des MCC et JSON (sélection front, obligatoire
// depuis le patch du 2027-12-27 côté index.php). Clé = nom de fichier,
// valeur = code parcours (ex. "BIO").
$parcoursMapping = [];
$fm = $_POST['fichiers_parcours'] ?? [];
if (is_array($fm)) {
    foreach ($fm as $nomFichier => $parcours) {
        $nomFichier = basename((string) $nomFichier);
        $parcours = strtoupper(trim((string) $parcours));
        if ($nomFichier !== '' && preg_match('/^[A-Z]{2,}$/', $parcours)) {
            $parcoursMapping[$nomFichier] = $parcours;
        }
    }
}

/* ⬅ NOUVEAU — REJET PRÉCOCE : tous les fichiers doivent être du même
   niveau/semestre (même regex qu'ApofileParser::parseFileNameMeta).
   Le fichier hétérogène est refusé AVANT tout parsing, avec un message
   précis à l'écran. */
$cohorts = [];
foreach ($names as $n) {
    $name = basename((string) $n);
    if (preg_match('/(L\d{1,2})\s*(S\d{1,2})\s*([A-Z]{2,})/i', $name, $m)) {
        $key = strtoupper($m[1]) . '/' . strtoupper($m[2]);
        $cohorts[$key][] = $name;
    }
}
if (count($cohorts) > 1) {
    $ref = '';
    $max = 0;
    foreach ($cohorts as $k => $fs) {
        if (count($fs) > $max) {
            $max = count($fs);
            $ref = $k;
        }
    }
    $outsiders = [];
    foreach ($cohorts as $k => $fs) {
        if ($k !== $ref) {
            foreach ($fs as $f) {
                $outsiders[] = '« ' . $f . ' » (' . $k . ')';
            }
        }
    }
    fail('Fichier(s) refusé(s) : ' . implode(', ', $outsiders)
        . ' — tous les fichiers doivent être du même niveau/semestre (' . $ref . ').');
}
/* FIN DU BLOC NOUVEAU */

$storage = dirname(__DIR__, 2) . '/storage';
if (!is_dir($storage) && !mkdir($storage, 0775, true)) {
    fail('Impossible de créer le dossier storage/.');
}

$token = bin2hex(random_bytes(16));
$groupFiles = [];

// NOUVEAU : référentiel d'appariement optionnel (export d'une session antérieure)
$referentiel = [];
$referentielWarnings = [];

// MCC optionnels : parsés UNE fois (valables pour tous les parcours du lot,
// le rejet précoce garantissant une cohorte de semestre unique).
$mccDocs = [];
$mccWarnings = [];

try {
    foreach ($names as $i => $name) {
        $orig = basename((string) $name);
        if (strtolower(pathinfo($orig, PATHINFO_EXTENSION)) !== 'xlsx') {
            throw new \RuntimeException("Fichier « $orig » : seul .xlsx est accepté.");
        }
        if (($files['error'][$i] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_OK) {
            throw new \RuntimeException('Fichier « ' . $orig . ' » : erreur de téléversement (code ' . ($files['error'][$i] ?? '?') . ').');
        }
        $tmp = $storage . '/' . $token . '_' . $i . '.xlsx';
        if (!move_uploaded_file($files['tmp_name'][$i], $tmp)) {
            throw new \RuntimeException('Fichier « ' . $orig . ' » : déplacement du fichier temporaire impossible.');
        }
        $groupFiles[$tmp] = $orig;
    }

    [$redouIds, $redouSource] = loadRedoublants($storage);

    // NOUVEAU : lecture du référentiel d'appariement (JSON).
    // Un JSON rattaché à un parcours ne peut être transmis qu'au parcours
    // correspondant ; s'il n'y en a qu'un et qu'il est rattaché, on le
    // charge en cache et on le filtre par parcours dans la boucle.
    $referentiel = loadReferentiel($storage, $token, $referentielWarnings);
    $referentielParcours = '';
    foreach (array_keys($parcoursMapping) as $nomRefJson) {
        if (strtolower(pathinfo($nomRefJson, PATHINFO_EXTENSION)) === 'json') {
            $referentielParcours = $parcoursMapping[$nomRefJson] ?? '';
            if ($referentielParcours !== '') {
                break;
            }
        }
    }

    $groups = [];
    $keys = [];
    $warnings = [];

    // Règle multi-parcours : JSON et MCC sont choisis PAR PARCOURS côté
    // RecalculPipeline — les DEUX sources sont donc chargées ici. Pour un
    // parcours donné, le JSON référentiel (clé cohorte.parcours) prime sur
    // le MCC (filtre par semestre).
    $warnings = array_merge($warnings, $referentielWarnings);
    $mccDocs = loadMccDocs($storage, $token, $mccWarnings);
    $mccNoms = $mccNomsGlobal ?? [];
    $warnings = array_merge($warnings, $mccWarnings);

    foreach ($groupFiles as $tmp => $orig) {
        // Parcours de ce PV (APO_PVL2S3BIO.xlsx → BIO), même regex que le
        // rejet précoce et que parseFileNameMeta.
        $parcoursPV = '';
        if (preg_match('/(L\d{1,2})\s*(S\d{1,2})\s*([A-Z]{2,})/i', $orig, $mPV)) {
            $parcoursPV = strtoupper($mPV[3]);
        }

        // Un MCC ne sert qu'au parcours auquel il a été rattaché côté front
        // (règle validée 2026-12-27 : jamais de cross-parcours involontaire,
        // les UE communes portant des codes différents VI1DCUBB vs VI47CUBB).
        $mccDocsPV = [];
        foreach ($mccDocs as $di => $doc) {
            $nomMcc = $mccNoms[$di] ?? '';
            if (isset($parcoursMapping[$nomMcc]) && $parcoursMapping[$nomMcc] === $parcoursPV) {
                $mccDocsPV[] = $doc;
            }
        }

        // Idem pour le référentiel : seul le JSON du parcours courant prime.
        $referentielPV = [];
        if ($referentiel !== [] && $referentielParcours !== '' && $referentielParcours === $parcoursPV) {
            $referentielPV = $referentiel;
        }

        $analysis = ApofileParser::fromFile($tmp, $orig)->analyze($redouIds, $mccDocsPV, $referentielPV);
        @unlink($tmp);

        $fn = $analysis['meta']['fileNameParsed'] ?? null;
        $obj = $analysis['meta']['objetParsed'] ?? null;
        $label = $fn['parcours'] ?? '';
        if ($label === '') {
            $label = preg_replace('/\.xlsx$/i', '', $orig);
        }

        // (niveau · semestre) n'est plus répété par parcours : il passe dans le titre global
        $baseKey = ($obj['annee'] ?? '?') . '/' . ($fn['semestre'] ?? '?');
        $n = $keys[$baseKey] ?? 0;
        $key = $n > 0 ? $baseKey . ' #' . ($n + 1) : $baseKey;
        $keys[$baseKey] = $n + 1;

        foreach ($analysis['warnings'] as $w) {
            $warnings[] = $label . ' : ' . $w;
        }

        $groups[] = [
            'key' => $key,
            'label' => $label,
            'fileName' => $orig,
            'meta' => $analysis['meta'],
            'analysis' => $analysis,
        ];
    }

    // Cohorte commune (niveau + semestre) : affichée une seule fois en titre ;
    // les écarts sont signalés.
    $multiNiveau = null;
    $multiSemestre = null;
    $cohortKeys = [];
    foreach ($groups as $g) {
        $fn2 = $g['meta']['fileNameParsed'] ?? null;
        $cohortKeys[] = ($fn2['niveau'] ?? '') . '|' . ($fn2['semestre'] ?? '');
    }
    $uniqueCohorts = array_unique($cohortKeys);
    $cohort = null;
    if (count($uniqueCohorts) === 1) {
        $cohort = $uniqueCohorts[0];
    } else {
        $counts = array_count_values($cohortKeys);
        arsort($counts);
        $cohort = array_key_first($counts);
    }
    if ($cohort !== null) {
        [$cn, $cs] = explode('|', $cohort);
        if ($cn !== '' || $cs !== '') {
            $multiNiveau = $cn;
            $multiSemestre = $cs;
        }
        if (count($uniqueCohorts) > 1) {
            foreach ($groups as $g) {
                $fn3 = $g['meta']['fileNameParsed'] ?? null;
                $k3 = ($fn3['niveau'] ?? '') . '|' . ($fn3['semestre'] ?? '');
                if ($k3 !== $cohort) {
                    $warnCohort = trim(($fn3['niveau'] ?? '?') . ' ' . ($fn3['semestre'] ?? '?'));
                    $warnings[] = '« ' . $g['label'] . ' » est en ' . $warnCohort . ', pas en ' . trim($cn . ' ' . $cs) . " : ce fichier est inclus mais ses matières ne seront pas comparées avec les autres parcours.";
                }
            }
        }
    }

    $multi = [
        'meta' => [
            'multi' => true,
            'filesCount' => count($groups),
            'groupKeys' => array_values($keys),
            'redoublantSource' => $redouSource,
            'warnings' => $warnings,
            'niveau' => $multiNiveau,
            'semestre' => $multiSemestre,
            'generatedAt' => date('c'),
        ],
        'groups' => $groups,
        'global' => GlobalAggregator::build($groups, GlobalAggregator::MATCH_CODE4),
    ];

    $json = json_encode($multi, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    if (!is_string($json)) {
        fail('Encodage de l\'analyse impossible : ' . json_last_error_msg());
    }
    if (file_put_contents($storage . '/' . $token . '.json', $json) === false) {
        $last = error_get_last();
        fail('Écriture de l\'analyse dans storage/ impossible. ' . ($last ? 'Dernière erreur PHP : ' . $last['message'] : 'Vérifiez les droits d\'écriture.'));
    }
} catch (Throwable $e) {
    foreach (array_keys($groupFiles) as $f) {
        @unlink($f);
    }
    fail('Lecture des fichiers impossible : ' . $e->getMessage() . ' [' . basename($e->getFile()) . ':' . $e->getLine() . ']');
}

cleanStorage($storage, 24 * 3600);

echo json_encode([
    'ok' => true,
    'token' => $token,
    'meta' => $multi['meta'],
    'groups' => array_map(
        static fn(array $g): array => ['label' => $g['label'], 'fileName' => $g['fileName']],
        $multi['groups']
    ),
], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);

function loadMccDocs(string $storage, string $token, array &$warnings): array
{
    $f = $_FILES['mccFiles'] ?? null;
    if ($f === null || !is_array($f) || empty($f['name'])) {
        return []; // pas de MCC : analyse normale, notes PV uniquement
    }

    $docs = [];
    $nomsMcc = [];
    $names = $f['name'];
    foreach ($names as $i => $name) {
        if (($f['error'][$i] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_OK) {
            $warnings[] = 'Fichier MCC « ' . basename((string) $name) . ' » : erreur de téléversement — ignoré.';
            continue;
        }
        $tmp = $storage . '/' . $token . '_mcc_' . $i . '.upload';
        if (!move_uploaded_file($f['tmp_name'][$i], $tmp)) {
            $warnings[] = 'Fichier MCC « ' . basename((string) $name) . ' » : déplacement impossible — ignoré.';
            continue;
        }
        try {
            $doc = (new MccParser())->parseFile($tmp);
            foreach ($doc->warnings as $w) {
                $warnings[] = 'MCC « ' . basename((string) $name) . ' » : ' . $w;
            }
            $docs[] = $doc;
            $nomsMcc[] = basename((string) $name);
        } catch (\Throwable $e) {
            $warnings[] = 'MCC « ' . basename((string) $name) . ' » : lecture impossible (' . $e->getMessage() . ') — ignoré.';
        } finally {
            @unlink($tmp);
        }
    }
    // Noms d'origine alignés sur $docs (index parallèle) : sert au
    // rattachement par parcours dans la boucle d'analyse.
    global $mccNomsGlobal;
    $mccNomsGlobal = $nomsMcc;
    return $docs;
}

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

function loadReferentiel(string $storage, string $token, array &$warnings): array
{
    // Le champ s'appelle 'appariementsFiles' et est un tableau (multi-fichiers).
    $f = $_FILES['appariementsFiles'] ?? null;
    if ($f === null || !is_array($f) || empty($f['name'])) {
        return []; // pas de référentiel : comportement historique
    }

    $referentiel = [];
    $uesIsAssoc = null;   // structure de « ues » du 1er référentiel (true = indexé par code)
    $seenCodes = [];     // code UE => nom du fichier source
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

            $ues = $data['ues'];
            $isAssoc = $ues !== [] && array_keys($ues) !== range(0, count($ues) - 1);

            if ($referentiel === []) {
                // 1er référentiel : on le garde tel quel (structure de référence).
                $referentiel = $data;
                $uesIsAssoc = $isAssoc;
                foreach ($ues as $k => $ue) {
                    $code = $isAssoc ? (string) $k : referentielUeCode($ue);
                    if ($code !== '') {
                        $seenCodes[$code] = basename((string) $name);
                    }
                }
                continue;
            }

            // Référentiel(s) suivants : FUSION par code UE.
            if ($version > (int) ($referentiel['version'] ?? 1)) {
                $referentiel['version'] = $version;
            }
            if ($isAssoc !== $uesIsAssoc) {
                $warnings[] = 'Référentiel « ' . basename((string) $name) . ' » : structure de « ues » différente (indexé par code vs liste) — fusion best-effort.';
            }

            if ($uesIsAssoc) {
                foreach ($ues as $k => $ue) {
                    $code = $isAssoc ? (string) $k : referentielUeCode($ue);
                    if ($code !== '') {
                        if (isset($seenCodes[$code])) {
                            $warnings[] = 'UE « ' . $code . ' » présente à la fois dans « ' . $seenCodes[$code] . ' » et « ' . basename((string) $name) . ' » — version la plus récente conservée.';
                        } else {
                            $seenCodes[$code] = basename((string) $name);
                        }
                        $referentiel['ues'][$code] = $ue;
                    } else {
                        $referentiel['ues'][$k] = $ue; // clé d'origine si code introuvable
                    }
                }
            } else {
                foreach ($ues as $ue) {
                    $code = referentielUeCode($ue);
                    if ($code !== '') {
                        if (isset($seenCodes[$code])) {
                            $warnings[] = 'UE « ' . $code . ' » présente à la fois dans « ' . $seenCodes[$code] . ' » et « ' . basename((string) $name) . ' » — version la plus récente conservée.';
                            // liste : on remplace l'entrée existante au même code
                            foreach ($referentiel['ues'] as $j => $existing) {
                                if (referentielUeCode($existing) === $code) {
                                    $referentiel['ues'][$j] = $ue;
                                    break;
                                }
                            }
                            continue;
                        }
                        $seenCodes[$code] = basename((string) $name);
                    }
                    $referentiel['ues'][] = $ue;
                }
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
        $warnings[] = count($names) . ' référentiels d\'appariement fusionnés (' . count($seenCodes) . ' codes UE au total).';
    }

    return $referentiel;
}

/** Extrait le code UE d'une entrée de référentiel (best-effort, selon la structure du JSON). */
function referentielUeCode(array $ue): string
{
    foreach (['code', 'ue', 'ueCode', 'codeUe', 'code_ue'] as $field) {
        if (isset($ue[$field]) && is_string($ue[$field])) {
            return trim($ue[$field]);
        }
    }
    return '';
}

function cleanStorage(string $dir, int $maxAgeSec): void
{
    foreach (glob($dir . '/*.json') ?: [] as $f) {
        if (is_file($f) && (time() - filemtime($f)) > $maxAgeSec) {
            @unlink($f);
        }
    }
}