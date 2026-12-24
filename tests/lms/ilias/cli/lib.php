<?php
// Shared by the harness scripts: ILIAS bootstrap as root, --name=value options, JSON output.
declare(strict_types=1);

chdir('/var/www/html');
require './vendor/composer/vendor/autoload.php';

const HARNESS_ROOT_REF_ID = 1;
const HARNESS_USER_ROLE_ID = 4;

$harness_startup = new ILIAS\Cron\CLI\StartUp('default', 'root');
$harness_startup->authenticate();

function harness_options(array $names): array
{
    $options = getopt('', array_map(fn($name) => "$name:", $names));
    foreach ($names as $name) {
        if (!isset($options[$name])) {
            fwrite(STDERR, "Missing --$name\n");
            exit(1);
        }
    }
    return $options;
}

function harness_output(array $data): void
{
    echo "\n", json_encode($data, JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), "\n";
}
