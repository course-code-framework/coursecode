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
// Someone who has never signed in must choose a new password first
$user->setLastLogin(date('Y-m-d H:i:s'));
$user->setLastPasswordChangeTS(time());
$user->setTitle($user->getFullname());
$user->update();
$DIC->rbac()->admin()->assignUser(HARNESS_USER_ROLE_ID, $user->getId());
harness_output(['id' => $user->getId()]);
