<?php
// Moodle configuration for the real-LMS tests. Holds no real secrets.
unset($CFG);
global $CFG;
$CFG = new stdClass();
$CFG->dbtype = 'pgsql';
$CFG->dblibrary = 'native';
$CFG->dbhost = 'db';
$CFG->dbname = 'moodle';
$CFG->dbuser = 'moodle';
$CFG->dbpass = 'moodle';
$CFG->prefix = 'mdl_';
$CFG->wwwroot = 'http://lms.test';
$CFG->dataroot = '/var/www/moodledata';
$CFG->admin = 'admin';
$CFG->directorypermissions = 02777;
$CFG->passwordpolicy = 0;
$CFG->noemailever = true;
// PHP problems go to the container log, which is saved when a test fails
$CFG->debug = E_ALL;
$CFG->debugdisplay = 0;
require_once(__DIR__ . '/public/lib/setup.php');
