<?php
// Shared by the harness scripts: Moodle bootstrap, --name=value options, JSON output.
define('CLI_SCRIPT', true);
require('/var/www/html/config.php');
require_once($CFG->libdir . '/clilib.php');

const HARNESS_COURSE = 'LMSTEST';

function harness_options(array $names): array {
    $options = getopt('', array_map(fn($name) => "$name:", $names));
    foreach ($names as $name) {
        if (!isset($options[$name])) {
            cli_error("Missing --$name");
        }
    }
    return $options;
}

function harness_output($data): void {
    echo json_encode($data, JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), "\n";
}
