<?php
// Adds a SCORM 2004 module to the repository root: --zip=/packages/x.zip --name=x --popup=0|1
// The same steps as ilObjSAHSLearningModuleGUI::uploadObject, which only takes a browser upload.
require __DIR__ . '/lib.php';

$options = harness_options(['zip', 'name', 'popup']);
(new ilSetting('lm'))->set('scorm_lp_auto_activate', '1'); // Learning progress from the module's status
$DIC->settings()->set('enable_tracking', '1');

chdir('/var/www/html/public'); // The importer finds its stylesheets from here, as in a web request
$module = new ilObjSCORM2004LearningModule();
$module->setTitle($options['name']);
$module->setSubType('scorm2004');
$module->setDescription('');
$module->create(true);
$module->createReference();
$module->putInTree(HARNESS_ROOT_REF_ID);
$module->setPermissions(HARNESS_ROOT_REF_ID);
$module->createDataDirectory();
$DIC->legacyArchives()->unzip($options['zip'], $module->getDataDirectory(), false, false, false);
ilFileUtils::renameExecutables($module->getDataDirectory());
if ($module->readObject() === '') {
    fwrite(STDERR, "ILIAS could not read the manifest\n");
    exit(1);
}
$module->setLearningProgressSettingsAtUpload();

// Everything else keeps the defaults of a new module
$module = new ilObjSCORM2004LearningModule($module->getRefId());
$module->setTitle($options['name']);
$module->setOfflineStatus(false);
$module->setFourth_edition(true);
$module->setOpenMode($options['popup'] ? 5 : 0);
$module->update();
$operations = ilRbacReview::_getOperationIdsByName(['visible', 'read']);
$DIC->rbac()->admin()->grantPermission(HARNESS_USER_ROLE_ID, $operations, $module->getRefId());

$row = $DIC->database()->fetchAssoc(
    $DIC->database()->queryF('SELECT * FROM sahs_lm WHERE id = %s', ['integer'], [$module->getId()])
);
harness_output(['refid' => $module->getRefId(), 'settings' => $row]);
