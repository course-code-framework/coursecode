<?php
// Creates and enrols a learner: --username=x --password=y
require(__DIR__ . '/lib.php');
require_once($CFG->dirroot . '/user/lib.php');
require_once($CFG->libdir . '/enrollib.php');

$options = harness_options(['username', 'password']);
$userid = \core\user::create_user((object) [
    'username' => $options['username'],
    'password' => $options['password'],
    'firstname' => 'Zoë',
    'lastname' => $options['username'],
    'email' => $options['username'] . '@example.com',
    'auth' => 'manual',
    'confirmed' => 1,
    'mnethostid' => $CFG->mnet_localhost_id,
]);
$courseid = $DB->get_field('course', 'id', ['shortname' => HARNESS_COURSE], MUST_EXIST);
$roleid = $DB->get_field('role', 'id', ['shortname' => 'student'], MUST_EXIST);
if (!enrol_try_internal_enrol($courseid, $userid, $roleid)) {
    cli_error('Could not enrol the learner');
}
harness_output(['id' => $userid]);
