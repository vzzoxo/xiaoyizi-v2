const express = require('express');
const shop = require('../../services/shop');
const db = require('../../services/database');

const router = express.Router();

function clientIp(req) {
  return req.clientIp || req.ip || 'admin';
}

// 商品汇总（用于角标刷新）
router.get('/shop/summary', (req, res) => {
  res.json({ ok: true, summary: shop.getShopSummary() });
});

// 商品列表 + 汇总
router.get('/shop/items', (req, res) => {
  res.json({
    ok: true,
    items: shop.listAllItemsAdmin(),
    summary: shop.getShopSummary(),
  });
});

// 新增商品
router.post('/shop/items', express.json(), (req, res) => {
  const r = shop.createItem(req.body || {});
  if (!r.ok) return res.status(400).json(r);
  try {
    db.addAuditLog(req.user?.id || null, 'admin_shop_create', `新增商品: ${r.id} (${req.body?.name || ''})`, clientIp(req));
  } catch (_) {}
  res.json({ ...r, items: shop.listAllItemsAdmin(), summary: shop.getShopSummary() });
});

// 更新商品（名称/图标/描述/价格/库存/限购/排序/上下架）
router.post('/shop/items/:id', express.json(), (req, res) => {
  const r = shop.updateItem(req.params.id, req.body || {});
  if (!r.ok) return res.status(400).json(r);
  try {
    const detail = Array.isArray(r.changes) && r.changes.length > 0
      ? `更新商品: ${req.params.id} (${r.changes.join('，')})`
      : `更新商品: ${req.params.id}`;
    db.addAuditLog(req.user?.id || null, 'admin_shop_update', detail, clientIp(req));
  } catch (_) {}
  res.json({ ...r, items: shop.listAllItemsAdmin(), summary: shop.getShopSummary() });
});

// 删除商品（保留历史订单，清理未售出卡密/邀请码池）
router.delete('/shop/items/:id', (req, res) => {
  const r = shop.deleteItem(req.params.id);
  if (!r.ok) return res.status(400).json(r);
  try {
    const extra = r.pendingOrders > 0 ? `，含 ${r.pendingOrders} 笔待发货订单` : '';
    db.addAuditLog(req.user?.id || null, 'admin_shop_delete', `删除商品: ${r.id} (${r.name || ''}${extra})`, clientIp(req));
  } catch (_) {}
  res.json({ ...r, items: shop.listAllItemsAdmin(), summary: shop.getShopSummary() });
});

// 批量生成邀请码入库（库存 = 未售出邀请码数量）
router.post('/shop/items/:id/generate-invites', express.json(), (req, res) => {
  const r = shop.generateInviteCodes(req.params.id, req.body?.count);
  if (!r.ok) return res.status(400).json(r);
  try {
    db.addAuditLog(req.user?.id || null, 'admin_shop_gen_invites', `批量生成邀请码: ${req.params.id} +${r.added}（可用 ${r.available}）`, clientIp(req));
  } catch (_) {}
  res.json({ ...r, items: shop.listAllItemsAdmin(), summary: shop.getShopSummary() });
});

// 批量导入卡密
router.post('/shop/items/:id/cdk', express.json(), (req, res) => {
  const r = shop.importCdkCodes(req.params.id, req.body?.codes || '');
  if (!r.ok) return res.status(400).json(r);
  try {
    db.addAuditLog(req.user?.id || null, 'admin_shop_cdk', `导入卡密: ${req.params.id} +${r.added}（跳过重复 ${r.skipped || 0}）`, clientIp(req));
  } catch (_) {}
  res.json({ ...r, items: shop.listAllItemsAdmin(), summary: shop.getShopSummary() });
});

// 查看卡密 / 邀请码池
router.get('/shop/items/:id/pool', (req, res) => {
  const page = Number(req.query?.page) || 1;
  const pageSize = Number(req.query?.pageSize) || 50;
  const status = String(req.query?.status || 'available').trim();
  const r = shop.listPoolCodes(req.params.id, page, pageSize, status);
  if (!r.ok) return res.status(400).json(r);
  res.json(r);
});

// 删除单个未售出卡密 / 邀请码
router.delete('/shop/items/:id/pool/:codeId', (req, res) => {
  const r = shop.deletePoolCode(req.params.id, req.params.codeId);
  if (!r.ok) return res.status(400).json(r);
  try {
    db.addAuditLog(req.user?.id || null, 'admin_shop_cdk_delete', `删除未售出库存码: ${req.params.id} #${req.params.codeId}（余 ${r.available}）`, clientIp(req));
  } catch (_) {}
  res.json({ ...r, items: shop.listAllItemsAdmin(), summary: shop.getShopSummary() });
});

// 订单列表（支持状态筛选 + 搜索 + 分页）
router.get('/shop/orders', (req, res) => {
  const page = Number(req.query?.page) || 1;
  const pageSize = Number(req.query?.pageSize) || 20;
  const status = String(req.query?.status || '').trim();
  const search = String(req.query?.q || req.query?.search || '').trim();
  res.json({ ok: true, ...shop.listOrdersAdmin(page, pageSize, status, search) });
});

// 人工发货
router.post('/shop/orders/:id/fulfill', express.json(), (req, res) => {
  const r = shop.fulfillOrder(req.params.id, req.body?.delivery || '', req.body?.adminNote || '');
  if (!r.ok) return res.status(400).json(r);
  try {
    db.addAuditLog(req.user?.id || null, 'admin_shop_fulfill', `订单发货: #${req.params.id}`, clientIp(req));
  } catch (_) {}
  res.json({ ...r, summary: shop.getShopSummary() });
});

module.exports = router;
