<?php
// tests/recalcul-pipeline-check.php — php tests/recalcul-pipeline-check.php
require __DIR__ . '/../vendor/autoload.php';

use AnalyticsNotes\MccParser;
use AnalyticsNotes\NoteRecalculator;
use AnalyticsNotes\RecalculPipeline;

$doc = (new MccParser())->parseFile(__DIR__ . '/fixtures/mcc-bio-l2-2026-2027.xls');

// Étudiant réel APO_PVL2S3BIO (22412750) — 4 UE simplifiées, données réelles
$student = [
    'id' => 'TEST',
    'nom' => 'X',
    'prenom' => 'Y',
    'ues' => [
        [
            'code' => 'VI1DCUBB',
            'note' => 10.238,
            'resultat' => 'ACQ',
            'sessionPrecedente' => false,
            'exams' => [
                ['code' => 'VIA2CMBBE1', 'name' => 'CC1', 'raw' => '9.405', 'note' => 9.405],
                ['code' => 'VIA2CMBBE2', 'name' => 'CC2', 'raw' => '7.792', 'note' => 7.792],
                ['code' => 'VIA2CMBBE3', 'name' => 'CC3', 'raw' => '9.352', 'note' => 9.352],
                ['code' => 'VIA2CMBBTP', 'name' => 'TP', 'raw' => '13.69', 'note' => 13.69],
            ]
        ],
        [
            'code' => 'VI1DCUDF',
            'note' => 11.688,
            'resultat' => 'ACQ',
            'sessionPrecedente' => false,
            'exams' => [
                ['code' => 'VIA2CMD1E1', 'name' => 'CC1', 'raw' => '12.584', 'note' => 12.584],
                ['code' => 'VIA2CMD1E2', 'name' => 'CC2', 'raw' => '8.73', 'note' => 8.73],
                ['code' => 'VIA2CMD3E1', 'name' => 'Herbier', 'raw' => '18', 'note' => 18.0],
                ['code' => 'VIA2CMD3E2', 'name' => 'TP2', 'raw' => '10.8', 'note' => 10.8],
                ['code' => 'VIA2CMD3E3', 'name' => 'TP3', 'raw' => '14.5', 'note' => 14.5],
            ]
        ],
        [
            'code' => 'VI1DCUIP',
            'note' => 10.347,
            'resultat' => 'ACQ',
            'sessionPrecedente' => false,
            'exams' => [
                ['code' => 'VIA2CMIPE1', 'name' => 'CC1', 'raw' => '9.56', 'note' => 9.56],
                ['code' => 'VIA2CMIPE2', 'name' => 'CC2', 'raw' => '8.91', 'note' => 8.91],
                ['code' => 'VIA2CMIPE3', 'name' => 'Analyse', 'raw' => '14', 'note' => 14.0],
            ]
        ],
            // UE en ABJ sur les 3 épreuves SC + 1 note → note unique résiduale → DEF
        [
            'code' => 'VI1DCUIF',
            'note' => null,
            'resultat' => 'DEF',
            'sessionPrecedente' => false,
            'exams' => [
                ['code' => 'VIA2CMIFE1', 'name' => 'Eval. TD', 'raw' => 'ABJ', 'note' => null],
                ['code' => 'VIA2CMIFE2', 'name' => 'Eval. synt', 'raw' => 'ABJ', 'note' => null],
                ['code' => 'VIA2CMIFE3', 'name' => 'Eval. capa', 'raw' => '6.5', 'note' => 6.5],
                ['code' => 'VIA2CMIFE4', 'name' => 'Oraux TD', 'raw' => 'ABJ', 'note' => null],
            ]
        ],
    ],
];

$pipeline = new RecalculPipeline();
$r = $pipeline->recalculerEtudiant($student, [$doc], [], [
    0 => 'Bioch. bio. mol. fond.',
    1 => 'Diversité fct angiosp.',
    2 => 'Intro physiologie animale',
    3 => 'Immunologie fondamentale',
]);

$failures = [];
$check = function (string $label, bool $ok) use (&$failures) {
    echo ($ok ? 'OK  ' : 'FAIL') . " | $label\n";
    if (!$ok) {
        $failures[] = $label;
    }
};

// Biochimie : 9.405×0.75 + 7.792×1.5 + 9.352×1.75 + 13.69×2 = 10.415
$check('Biochimie recalculée ≈ 10.42', $r['ues'][0] !== null
    && abs($r['ues'][0]['moyenne'] - 10.415) < 0.01);
// Diversité : exactement 11.688
$check('Diversité recalculée = 11.688', $r['ues'][1] !== null
    && abs($r['ues'][1]['moyenne'] - 11.688) < 0.01);
// Physiologie : 9.56×1 + 8.91×1.25 + 14×0.75 = 10.399
$check('Physiologie ≈ 10.40', $r['ues'][2] !== null
    && abs($r['ues'][2]['moyenne'] - 10.399) < 0.01);
// Immunologie : ABI sur 3 épreuves SC → 0 comptés, 1 note (0) sur AC…
// ici Eval. capa est une note 0 sur AC → note unique résiduale → DEF
$check('Immunologie : note unique résiduale → DEF', $r['ues'][3] !== null
    && $r['ues'][3]['statut'] === 'DEF');
// Semestre : DEF présent → DEF sans moyenne
$check('Semestre DEF (UE défaillante)', $r['semestre']['statut'] === 'DEF'
    && $r['semestre']['moyenne'] === null);

exit($failures ? 1 : 0);