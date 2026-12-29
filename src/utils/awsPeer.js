const PROTO_RANK = { vless: 0, hy2: 1, ss: 2 };

/**
 * 查找同 IP / 同 ssh_host 下已绑定 AWS 实例的非手动兄弟节点
 */
function findPeerAwsNode(node, allNodes) {
  if (!node || node.is_manual) return null;
  const host = String(node.host || '').trim();
  const sshHost = String(node.ssh_host || '').trim();
  if (!host && !sshHost) return null;

  const peers = (allNodes || []).filter((p) => {
    if (!p || p.id === node.id || p.is_manual || !p.aws_instance_id) return false;
    const ph = String(p.host || '').trim();
    const ps = String(p.ssh_host || '').trim();
    return Boolean(
      (ph && (ph === host || (sshHost && ph === sshHost))) ||
      (ps && (ps === host || (sshHost && ps === sshHost)))
    );
  });
  peers.sort((a, b) => (PROTO_RANK[a.protocol] ?? 3) - (PROTO_RANK[b.protocol] ?? 3));
  return peers[0] || null;
}

/**
 * 为可绑定节点列表附加同机 AWS 联动信息（供 SSR 与 JSON 接口复用）
 */
function buildAwsBindingRows(allNodes) {
  const list = allNodes || [];
  return list
    .filter((n) => n && !n.is_manual)
    .map((n) => {
      const peer = n.aws_instance_id ? null : findPeerAwsNode(n, list);
      return {
        id: n.id,
        name: n.name,
        host: n.host,
        protocol: n.protocol || 'vless',
        aws_instance_id: n.aws_instance_id || null,
        aws_type: n.aws_type || null,
        aws_region: n.aws_region || null,
        aws_account_id: n.aws_account_id || null,
        linked_aws: peer ? {
          peerId: peer.id,
          peerName: peer.name,
          peerProtocol: peer.protocol || 'vless',
          aws_instance_id: peer.aws_instance_id,
          aws_type: peer.aws_type || null,
          aws_region: peer.aws_region || null,
          aws_account_id: peer.aws_account_id || null,
        } : null,
      };
    });
}

module.exports = { findPeerAwsNode, buildAwsBindingRows };
