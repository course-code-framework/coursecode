<?php
// Prints what Moodle recorded: --username=x --cmid=n
// attempts: { number: { element: value } } straight from the tracking tables; grade: the gradebook.
require(__DIR__ . '/lib.php');
require_once($CFG->libdir . '/gradelib.php');

$options = harness_options(['username', 'cmid']);
$userid = $DB->get_field('user', 'id', ['username' => $options['username']], MUST_EXIST);
$cm = get_coursemodule_from_id('scorm', $options['cmid'], 0, false, MUST_EXIST);

$rows = $DB->get_records_sql(
    'SELECT v.id, a.attempt, e.element, v.value
       FROM {scorm_scoes_value} v
       JOIN {scorm_attempt} a ON a.id = v.attemptid
       JOIN {scorm_element} e ON e.id = v.elementid
      WHERE a.scormid = :scormid AND a.userid = :userid
   ORDER BY v.id',
    ['scormid' => $cm->instance, 'userid' => $userid]
);
$attempts = [];
foreach ($rows as $row) {
    $attempts[$row->attempt][$row->element] = $row->value;
}
$grades = grade_get_grades($cm->course, 'mod', 'scorm', $cm->instance, $userid);
$grade = $grades->items ? $grades->items[0]->grades[$userid]->grade : null;
harness_output(['attempts' => (object) $attempts, 'grade' => $grade === null ? null : (float) $grade]);
