<?php
// Adds a user who can sign in straight away: --username=x --password=y
require __DIR__ . '/lib.php';

$options = harness_options(['username', 'password']);
$user = new ilObjUser();
$user->create();
$user->saveAsNew();
$user->setLogin($options['username']);
$user->setPasswd($options['password'], ilObjUser::PASSWD_PLAIN);
$user->setFirstname('Zoë');
$user->setLastname("O'Learner");
$user->setEmail($options['username'] . '@example.com');
$user->setActive(true);
$user->setTimeLimitUnlimited(true);
$user->setAgreeDate(date('Y-m-d H:i:s'));
// Otherwise ILIAS asks for a new password
$user->setLastPasswordChangeTS(time());
$user->setPasswordPolicyResetStatus(false);
$user->setTitle($user->getFullname());
$user->update();
$DIC->rbac()->admin()->assignUser(HARNESS_USER_ROLE_ID, $user->getId());
$saved = new ilObjUser($user->getId());
fwrite(STDERR, json_encode([$saved->isPasswordChangeDemanded(), $saved->getPasswordPolicyResetStatus(), $saved->getLastPasswordChangeTS(), $saved->isPasswordExpired(), $saved->getAuthMode()]));
harness_output(['id' => $user->getId()]);
