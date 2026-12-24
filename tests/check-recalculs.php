<?php
// php tests/check-recalculs.php <token>
require __DIR__ . '/../vendor/autoload.php';
$path = __DIR__ . '/../storage/' . ($argv[1] ?? '') . '.json';
if (!is_file($path)) {
    echo "JSON introuvable : $path\n";
    exit(1);
}
$j = json_decode((string) file_get_contents($path), true);
if (!is_array($j)) {
    echo "JSON illisible\n";
    exit(1);
}
if (array_key_exists('recalculs', $j)) {
    if (is_array($j['recalculs']) && $j['recalculs'] !== []) {
        echo 'recalculs OK (' . count($j['recalculs']) . " étudiants)\n";
        foreach ($j['recalculs'] as $i => $r) {
            if (!empty($r['ues'][0])) {
                echo "Étudiant #$i : " . json_encode($r['ues'][0], JSON_UNESCAPED_UNICODE) . "\n";
                break;
            }
        }
    } else {
        echo "Clé 'recalculs' présente mais NULL — aucun MCC n'a été pris en compte au téléversement.\n";
        echo "Vérifiez : (1) le fichier MCC était bien déposé dans le champ « Fichiers MCC » ;\n";
        echo "(2) que upload.php passe bien \$mccDocs à analyze().\n";
    }
} else {
    echo "Clé 'recalculs' ABSENTE du retour d'analyze() — modification 3c manquante dans src/ApofileParser.php.\n";
    echo "Clés du JSON : " . implode(', ', array_keys($j)) . "\n";
}