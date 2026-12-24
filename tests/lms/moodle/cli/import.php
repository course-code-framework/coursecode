<?php
// Adds a SCORM activity from a zip: --zip=/packages/x.zip --name=X --popup=0|1
require(__DIR__ . '/lib.php');
require_once($CFG->dirroot . '/course/modlib.php');
require_once($CFG->dirroot . '/mod/scorm/locallib.php');

$options = harness_options(['zip', 'name', 'popup']);
\core\session\manager::set_user(get_admin());
$course = $DB->get_record('course', ['shortname' => HARNESS_COURSE], '*', MUST_EXIST);

$draftid = file_get_unused_draft_itemid();
get_file_storage()->create_file_from_pathname([
    'component' => 'user', 'filearea' => 'draft', 'itemid' => $draftid, 'filepath' => '/',
    'contextid' => context_user::instance($USER->id)->id, 'filename' => basename($options['zip']),
], $options['zip']);

// Site defaults, as in the activity form, except for the display mode.
$defaults = (array) get_config('scorm');
$names = ['skipview', 'hidebrowse', 'displaycoursestructure', 'hidetoc', 'nav', 'navpositionleft',
    'navpositiontop', 'displayattemptstatus', 'grademethod', 'maxgrade', 'maxattempt', 'whatgrade',
    'forcenewattempt', 'lastattemptlock', 'forcecompleted', 'masteryoverride', 'auto', 'autocommit'];
$module = (object) (array_intersect_key($defaults, array_flip($names)) + [
    'modulename' => 'scorm',
    'module' => $DB->get_field('modules', 'id', ['name' => 'scorm'], MUST_EXIST),
    'course' => $course->id,
    'section' => 0,
    'visible' => 1,
    'visibleoncoursepage' => 1,
    'cmidnumber' => '',
    'groupmode' => 0,
    'groupingid' => 0,
    'name' => $options['name'],
    'intro' => '',
    'introformat' => FORMAT_HTML,
    'scormtype' => SCORM_TYPE_LOCAL,
    'packagefile' => $draftid,
    'packageurl' => '',
    'updatefreq' => SCORM_UPDATE_NEVER,
    'popup' => (int) $options['popup'],
    'width' => $defaults['framewidth'],
    'height' => $defaults['frameheight'],
    'timeopen' => 0,
    'timeclose' => 0,
]);
$module = add_moduleinfo($module, $course);
$scorm = $DB->get_record('scorm', ['id' => $module->instance], '*', MUST_EXIST);
if ($scorm->version !== 'SCORM_1.2' || !$scorm->launch) {
    cli_error("Moodle did not read the package as SCORM 1.2: version '{$scorm->version}', launch '{$scorm->launch}'");
}
harness_output(['cmid' => (int) $module->coursemodule, 'version' => $scorm->version]);
