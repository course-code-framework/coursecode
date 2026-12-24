<?php
// Prints what ILIAS recorded: --username=x --refid=n
// ILIAS stores a later visit's interactions and comments before the earlier ones, so they are sorted by time.
// Rows come straight from the tracking tables; progress is ILIAS's own learning progress.
require __DIR__ . '/lib.php';

$options = harness_options(['username', 'refid']);
$userid = (int) ilObjUser::_lookupId($options['username']);
$objid = ilObject::_lookupObjId((int) $options['refid']);
$db = $DIC->database();

$rows = static function (string $sql, array $values) use ($db): array {
    return $db->fetchAll($db->queryF($sql, array_fill(0, count($values), 'integer'), $values));
};
$node = $rows(
    'SELECT n.* FROM cmi_node n JOIN cp_node p ON p.cp_node_id = n.cp_node_id WHERE p.slm_id = %s AND n.user_id = %s',
    [$objid, $userid]
)[0] ?? null;
$id = (int) ($node['cmi_node_id'] ?? 0);
harness_output([
    'node' => $node,
    'interactions' => $rows(
        'SELECT * FROM cmi_interaction WHERE cmi_node_id = %s ORDER BY c_timestamp, cmi_interaction_id',
        [$id]
    ),
    'patterns' => array_column($rows(
        'SELECT r.pattern FROM cmi_correct_response r JOIN cmi_interaction i ON i.cmi_interaction_id = r.cmi_interaction_id
          WHERE i.cmi_node_id = %s ORDER BY r.cmi_correct_resp_id',
        [$id]
    ), 'pattern'),
    'objectives' => $rows(
        'SELECT * FROM cmi_objective WHERE cmi_node_id = %s AND COALESCE(cmi_interaction_id, 0) = 0 ORDER BY cmi_objective_id',
        [$id]
    ),
    'comments' => $rows('SELECT * FROM cmi_comment WHERE cmi_node_id = %s ORDER BY c_timestamp, cmi_comment_id', [$id]),
    'user' => $rows('SELECT * FROM sahs_user WHERE obj_id = %s AND user_id = %s', [$objid, $userid])[0] ?? null,
    'progress' => ilLPStatus::_lookupStatus($objid, $userid)
]);
