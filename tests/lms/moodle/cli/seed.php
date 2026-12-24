<?php
// Creates the course that holds the SCORM activities.
require(__DIR__ . '/lib.php');
require_once($CFG->dirroot . '/course/lib.php');

$DB->set_field('tool_usertours_tours', 'enabled', 0); // Tours would cover the page.
$course = create_course((object) [
    'fullname' => 'LMS tests',
    'shortname' => HARNESS_COURSE,
    'category' => core_course_category::get_default()->id,
]);
purge_all_caches();
harness_output(['course' => (int) $course->id]);
