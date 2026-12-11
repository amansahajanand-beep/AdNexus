import React, { useEffect, useMemo, useState } from 'react';
import { Pencil, ListChecks, Trash2 } from 'lucide-react';
import Button from '../ui/Button';
import TableSearchBar from '../ui/TableSearchBar';
import { filterRowsBySearch } from '../../utils/tableSearch';
import { SelectField } from '../ui/Field';
import UserFormModal from './UserFormModal';
import EditChannelsModal from './EditChannelsModal';
import { permissionBadgeList } from '../../utils/permissions';
import {
  buildPermissionSaveSummary,
  buildUserEditSummary,
  buildNewUserInventorySummary,
} from '../../utils/adminPermissionChanges';
import { usePartnerStore, saveUserLocal, syncPartnerNames } from '../../utils/partnerStore';
import { PermissionSaveSummary, UserEditChangeSummary } from './PermissionChangeSummary';
import Modal from '../ui/Modal';
import { getAllApps, getPartnerNames } from '../../mocks/appsData';
import SuccessModal from '../ui/SuccessModal';
import { getUserFacingMessage, logErrorForDebug } from '../../utils/userFacingError';
import { generatePassword } from '../../utils/passwordPolicy';
import { confirmDialog } from '../../hooks/useConfirmDialog';
import { showToast } from '../../hooks/useToast';

const inr = (n) => `₹${Math.round(Number(n) || 0).toLocaleString('en-IN')}`;
const usd = (n) => `$${(Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const signedInr = (n) => `${Number(n) < 0 ? '-' : '+'}${inr(Math.abs(n))}`;
const signedPct = (n) => `${Number(n) < 0 ? '' : '+'}${Number(n).toFixed(1)}%`;

/** App table for the partner / user popups: App, Status, Expense, Revenue, Net profit, Margin, ROAS, Signal. */
function PartnerAppsTable({ apps }) {
  const rows = apps.map((e) => e.row).filter(Boolean);
  const sum = (k) => rows.reduce((t, r) => t + (Number(r[k]) || 0), 0);
  const tExp = sum('expense');
  const tRev = sum('revenueInr');
  const tProfit = tRev - tExp;
  const sorted = [...apps].sort((a, b) => (Number(b.row?.profit) || 0) - (Number(a.row?.profit) || 0));
  return (
    <div className="table-wrap">
      <table className="data-table um-apps-table">
        <thead>
          <tr>
            <th>App</th>
            <th>Status</th>
            <th className="num">Expense ₹</th>
            <th className="num">Revenue ₹</th>
            <th className="num">Revenue $</th>
            <th className="num">Net profit ₹ ↓</th>
            <th className="num">Margin</th>
            <th className="num">ROAS</th>
            <th>Signal</th>
          </tr>
        </thead>
        <tbody>
          <tr className="um-apps-total">
            <td>Total · {apps.length} app{apps.length === 1 ? '' : 's'}</td>
            <td />
            <td className="num">{inr(tExp)}</td>
            <td className="num">{inr(tRev)}</td>
            <td className="num">{usd(sum('revenueUsd'))}</td>
            <td className={`num ${tProfit < 0 ? 'neg' : 'pos'}`}>{signedInr(tProfit)}</td>
            <td className={`num ${tProfit < 0 ? 'neg' : 'pos'}`}>{tRev ? signedPct((tProfit / tRev) * 100) : '—'}</td>
            <td className="num">{tExp ? `${(tRev / tExp).toFixed(2)}×` : '—'}</td>
            <td />
          </tr>
          {sorted.map((e) => {
            const r = e.row;
            return (
              <tr key={e.key}>
                <td>
                  <div className="um-app-name">{e.label}</div>
                  {e.label !== e.pkg && <div className="reporting-sub">{e.pkg}</div>}
                </td>
                {r ? (
                  <>
                    <td><span className="um-chip">{r.status}</span></td>
                    <td className="num">{inr(r.expense)}</td>
                    <td className="num">{inr(r.revenueInr)}</td>
                    <td className="num">{usd(r.revenueUsd)}</td>
                    <td className={`num ${r.profit < 0 ? 'neg' : 'pos'}`}>{signedInr(r.profit)}</td>
                    <td className={`num ${r.margin < 0 ? 'neg' : 'pos'}`}>{signedPct(r.margin)}</td>
                    <td className="num">{r.expense ? `${Number(r.roas).toFixed(2)}×` : '—'}</td>
                    <td><span className="um-chip">{r.signal}</span></td>
                  </>
                ) : (
                  <td colSpan={8} className="reporting-sub">No report data for this app</td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function IconEye({ crossed = false }) {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinejoin="round"
      />
      <circle cx="12" cy="12" r="3" stroke="currentColor" strokeWidth="1.75" />
      {crossed && (
        <path d="M4 4l16 16" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
      )}
    </svg>
  );
}

function IconCopy() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect x="9" y="9" width="11" height="11" rx="2" stroke="currentColor" strokeWidth="1.75" />
      <path
        d="M5 15V5a2 2 0 0 1 2-2h10"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function DomainUserPasswordCell({ user, onResetPassword, resetting }) {
  const [visible, setVisible] = useState(false);
  if (user.role === 'admin') {
    return <span className="admin-password-muted">—</span>;
  }
  const pwd = user.password;
  if (!pwd) {
    return (
      <button
        type="button"
        className="link-action admin-password-reset"
        disabled={resetting}
        title="Set a new password and show it here (old password cannot be recovered)"
        onClick={() => onResetPassword?.(user)}
      >
        {resetting ? 'Resetting…' : 'Reset to view'}
      </button>
    );
  }
  return (
    <div className="admin-password-cell">
      <code className="admin-password-value">{visible ? pwd : '••••••••'}</code>
      <button
        type="button"
        className="admin-password-icon-btn"
        onClick={() => setVisible((v) => !v)}
        title={visible ? 'Hide password' : 'Show password'}
        aria-label={visible ? 'Hide password' : 'Show password'}
      >
        <IconEye crossed={visible} />
      </button>
      <button
        type="button"
        className="admin-password-icon-btn"
        onClick={() => {
          try {
            navigator.clipboard?.writeText(pwd);
          } catch (_) { /* ignore */ }
        }}
        title="Copy password"
        aria-label="Copy password"
      >
        <IconCopy />
      </button>
    </div>
  );
}

/**
 * User List table with Add / Edit / Edit-Channels / Delete actions.
 * Persistence is delegated to parent callbacks (each returns a promise).
 *
 * Props:
 *   users, loading, error
 *   domains, domainsLoading
 *   onCreate(payload), onUpdate(id, payload), onSavePermissions(id, allowedDomains), onDelete(id)
 *   currentUserId
 */
export default function UserManagement({
  users = [], loading, error,
  domains = [], domainsLoading, catalogLoading = false, catalogRows = [], catalogLists = {},
  adsAccountOptions = [], adsAccountsLoading = false,
  networks = [],
  onCreate, onUpdate, onSavePermissions, onDelete,
  currentUserId,
  onLoadDomains,
  subAdmin = false,
}) {
  const [formOpen, setFormOpen] = useState(false);
  const [editingUser, setEditingUser] = useState(null);
  const [channelsUser, setChannelsUser] = useState(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState(null);
  const [search, setSearch] = useState('');
  const [successMsg, setSuccessMsg] = useState(null);
  const [resettingUserId, setResettingUserId] = useState(null);
  const [density, setDensity] = useState('comfortable');
  const [partnerFilter, setPartnerFilter] = useState('');
  const [networkFilter, setNetworkFilter] = useState('');
  const [roleFilter, setRoleFilter] = useState('');
  const [partnerViewId, setPartnerViewId] = useState(null);
  const [appsViewUser, setAppsViewUser] = useState(null);
  useEffect(() => { syncPartnerNames(getPartnerNames()); }, []);
  const catalog = useMemo(() => getAllApps(), []);
  const appByPkg = useMemo(() => new Map(catalog.map((a) => [a.packageName, a])), [catalog]);
  const appEntry = (pkg) => {
    const a = appByPkg.get(pkg);
    return { key: pkg, label: a ? a.name : pkg, pkg, row: a || null };
  };
  const appsOf = (u) => (u?.permissions?.allowedAppIds || []).map(String);
  // Apps of a partner = every app on the Apps page with that partner + apps assigned to its users.
  const partnerApps = (partnerId) => {
    const name = String(partnerNameById.get(partnerId) || '').toLowerCase();
    const map = new Map();
    catalog.filter((a) => String(a.partner || '').toLowerCase() === name)
      .forEach((a) => map.set(a.packageName, appEntry(a.packageName)));
    (Array.isArray(users) ? users : [])
      .filter((m) => partnerIdsFor(m.username).includes(partnerId))
      .forEach((m) => appsOf(m).forEach((a) => { if (!map.has(a)) map.set(a, appEntry(a)); }));
    return [...map.values()].sort((x, y) => x.label.localeCompare(y.label));
  };
  // Own apps + every app of the partners this user belongs to.
  const allAppsForUser = (u) => {
    const map = new Map(appsOf(u).map((a) => [a, appEntry(a)]));
    partnerIdsFor(u.username).forEach((id) => partnerApps(id).forEach((e) => map.set(e.key, e)));
    return [...map.values()].sort((x, y) => x.label.localeCompare(y.label));
  };
  const { partners, partnerIdsFor, nameFor } = usePartnerStore();
  const partnerNameById = useMemo(() => new Map(partners.map((p) => [p.id, p.name])), [partners]);
  const userNetworkIds = (u) => {
    const fromPerms = u.permissions?.allowedClientIds;
    if (Array.isArray(fromPerms) && fromPerms.length) return fromPerms.map(String);
    if (Array.isArray(u.allowedClientIds) && u.allowedClientIds.length) return u.allowedClientIds.map(String);
    return u.clientId ? [String(u.clientId)] : [];
  };
  const userRoleKey = (u) => (u.role === 'admin' ? 'admin' : u.permissions?.canManageUsers ? 'subadmin' : 'child');

  const showSuccess = (msg) => setSuccessMsg(msg);

  const handleResetPassword = async (u) => {
    if (!u?.id || u.role === 'admin') return;
    const ok = await confirmDialog({
      title: 'Reset password?',
      message:
        `Set a new password for “${u.username}” and show it in the list?\n\n`
        + 'The current password cannot be recovered from the database — only a new one can be stored for viewing.',
    });
    if (!ok) return;
    const nextPassword = generatePassword(u.username);
    setResettingUserId(u.id);
    try {
      await onUpdate(u.id, { password: nextPassword });
      showSuccess({
        type: 'password',
        username: u.username,
        password: nextPassword,
      });
    } catch (err) {
      logErrorForDebug(err, 'UserManagement reset password');
      window.alert(getUserFacingMessage(err, 'Could not reset password. Please try again.'));
    } finally {
      setResettingUserId(null);
    }
  };

  const filteredUsers = useMemo(
    () => filterRowsBySearch(
      (Array.isArray(users) ? users : []).filter((u) => (
        (!partnerFilter || partnerIdsFor(u.username).includes(partnerFilter))
        && (!networkFilter || u.role === 'admin' || userNetworkIds(u).includes(networkFilter))
        && (!roleFilter || userRoleKey(u) === roleFilter)
      )),
      search,
      (u) => [
      nameFor(u.username), u.email, ...partnerIdsFor(u.username).map((id) => partnerNameById.get(id)),
      u.username, u.role, u.id, u.password,
      u.networkName, u.networkCode,
      ...(u.permissions?.allowedDomains || []),
      ...(u.permissions?.allowedSites || []),
      ...(u.permissions?.allowedAppIds || []),
    ]),
    [users, search, partnerFilter, networkFilter, roleFilter, partners, partnerIdsFor, nameFor]
  );

  const domainLabelMap = useMemo(() => {
    const map = new Map();
    domains.forEach((d) => {
      map.set(d.id, d.label);
      if (d.domainName) map.set(d.domainName, d.label);
      if (d.appId) map.set(d.appId, d.label);
    });
    return map;
  }, [domains]);

  const formatUserScope = (user) => {
    if (user.role === 'admin') return 'All';
    const p = user.permissions || {};
    const parts = [];
    const domainsList = p.allowedDomains || [];
    const sitesList = p.allowedSites || [];
    const appsList = p.allowedAppIds || [];
    if (domainsList.length) {
      const labels = domainsList.map((id) => domainLabelMap.get(id) || id);
      parts.push(labels.length <= 2 ? labels.join(', ') : `${labels.slice(0, 2).join(', ')} +${labels.length - 2}`);
    }
    if (sitesList.length) parts.push(`${sitesList.length} site${sitesList.length === 1 ? '' : 's'}`);
    if (appsList.length) parts.push(`${appsList.length} app${appsList.length === 1 ? '' : 's'}`);
    return parts.length ? parts.join(' · ') : '—';
  };

  // Refresh domain list only when it's empty (first open or after an error).
  const openAdd = () => { if (!domains.length) onLoadDomains?.(); setEditingUser(null); setFormError(null); setFormOpen(true); };
  const openEdit = (u) => { if (!domains.length) onLoadDomains?.(); setEditingUser(u); setFormError(null); setFormOpen(true); };
  const openChannels = (u) => { if (!domains.length) onLoadDomains?.(); setChannelsUser(u); setFormError(null); };

  const handleSaveForm = async (fullPayload) => {
    const { _local, ...payload } = fullPayload;
    setSaving(true);
    setFormError(null);
    try {
      if (editingUser) {
        const oldUser = editingUser;
        await onUpdate(editingUser.id, payload);
        saveUserLocal(payload.username, _local, editingUser.username);
        setFormOpen(false);
        setEditingUser(null);
        const summary = buildUserEditSummary(oldUser, payload);
        if (payload.password && oldUser.role !== 'admin' && payload.role !== 'admin') {
          summary.changes = [
            { type: 'added', text: `Password: ${payload.password}` },
            ...(summary.changes || []),
          ];
        }
        showSuccess({ type: 'edit', ...summary });
      } else {
        await onCreate(payload);
        saveUserLocal(payload.username, _local);
        setFormOpen(false);
        const changes = payload.role !== 'admin' ? buildNewUserInventorySummary(payload) : [];
        if (payload.role !== 'admin' && payload.password) {
          changes.unshift({ type: 'added', text: `Password: ${payload.password}` });
        }
        showSuccess({ type: 'add', username: payload.username, changes });
      }
    } catch (err) {
      logErrorForDebug(err, 'UserManagement save');
      setFormError(getUserFacingMessage(err, 'Could not save user. Please try again.'));
      setSaving(false);
      throw err;
    }
    setSaving(false);
  };

  const handleSaveChannels = async (payload) => {
    setSaving(true);
    setFormError(null);
    const username = channelsUser?.username;
    try {
      await onSavePermissions(channelsUser.id, payload);
      const oldUser = channelsUser;
      setChannelsUser(null);
      showSuccess(buildPermissionSaveSummary(username, oldUser, payload));
    } catch (err) {
      logErrorForDebug(err, 'UserManagement channels');
      setFormError(getUserFacingMessage(err, 'Could not save permissions. Please try again.'));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (u) => {
    try {
      await onDelete(u.id);
      showToast({ message: `User “${u.username}” deleted` });
    } catch (err) {
      logErrorForDebug(err, 'UserManagement delete');
      showToast({
        message: getUserFacingMessage(err, 'Could not delete user. Please try again.'),
        timeout: 6000,
      });
    }
  };

  return (
    <div className="admin-panel">
      <SuccessModal
        open={!!successMsg}
        icon="💾"
        title={
          successMsg?.type === 'add' ? 'User Created' :
          successMsg?.type === 'edit' ? 'User Updated' :
          successMsg?.type === 'password' ? 'Password Reset' :
          'Permissions Updated'
        }
        onClose={() => setSuccessMsg(null)}
      >
        {successMsg?.type === 'add' && (
          <PermissionSaveSummary
            username={successMsg.username}
            added={(successMsg.changes || []).map((c) => c.text)}
          />
        )}
        {successMsg?.type === 'edit' && (
          <UserEditChangeSummary
            username={successMsg.username}
            changes={successMsg.changes}
          />
        )}
        {successMsg?.type === 'password' && (
          <div className="admin-password-reveal">
            <p>
              New password for <strong>{successMsg.username}</strong>:
            </p>
            <code className="admin-password-value admin-password-value-lg">{successMsg.password}</code>
            <div style={{ marginTop: 12 }}>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => {
                  try {
                    navigator.clipboard?.writeText(successMsg.password);
                  } catch (_) { /* ignore */ }
                }}
              >
                Copy password
              </button>
            </div>
            <p className="form-note" style={{ marginTop: 12 }}>
              It is also visible in the Password column (Show / Copy).
            </p>
          </div>
        )}
        {!successMsg?.type && (
          <PermissionSaveSummary
            username={successMsg?.username}
            added={successMsg?.added}
            removed={successMsg?.removed}
          />
        )}
      </SuccessModal>
      <div className="admin-panel-head">
        <h3 className="admin-panel-title">User List</h3>
        <div className="admin-panel-actions">
          <TableSearchBar
            value={search}
            onChange={setSearch}
            placeholder="Search user / role…"
          />
          <div className="table-density-toggle" role="group" aria-label="Table density">
            <button
              type="button"
              className={`table-density-btn${density === 'compact' ? ' active' : ''}`}
              onClick={() => setDensity('compact')}
            >
              Compact
            </button>
            <button
              type="button"
              className={`table-density-btn${density === 'comfortable' ? ' active' : ''}`}
              onClick={() => setDensity('comfortable')}
            >
              Comfortable
            </button>
          </div>
          <Button variant="primary" icon={<span>＋</span>} onClick={openAdd}>Add User</Button>
        </div>
      </div>

      {error && <div className="error-box">{error}</div>}

      <div className="um-filters">
        <SelectField
          label="Partner"
          value={partnerFilter}
          onChange={setPartnerFilter}
          placeholder="All partners"
          options={partners.map((p) => ({ value: p.id, label: p.name }))}
        />
        <SelectField
          label="Network"
          value={networkFilter}
          onChange={setNetworkFilter}
          placeholder="All networks"
          options={networks.filter((n) => !n.isPending && n.networkCode).map((n) => ({
            value: String(n.id),
            label: n.name ? `${n.name} (${n.networkCode})` : n.networkCode,
          }))}
        />
        <SelectField
          label="Role"
          value={roleFilter}
          onChange={setRoleFilter}
          placeholder="All roles"
          options={[
            { value: 'admin', label: 'Admin' },
            { value: 'subadmin', label: 'Sub-admin' },
            { value: 'child', label: 'Domain User' },
          ]}
        />
        {(partnerFilter || networkFilter || roleFilter) && (
          <Button variant="secondary" onClick={() => { setPartnerFilter(''); setNetworkFilter(''); setRoleFilter(''); }}>
            Clear filters
          </Button>
        )}
      </div>

      <div className="table-wrap">
        <table className={`data-table responsive-table admin-table admin-table--${density}`}>
          <thead>
            <tr>
              <th>ID No.</th>
              <th>Name</th>
              <th>User Name</th>
              <th>Email</th>
              <th>Partners</th>
              <th>Networks</th>
              <th>Role</th>
              <th>App Stack</th>
              <th>Password</th>
              <th>Permissions</th>
              <th>Domains</th>
              <th style={{ textAlign: 'right' }}>Actions</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              Array.from({ length: 5 }).map((_, i) => (
                <tr key={i}>{Array.from({ length: 12 }).map((_, j) => (
                  <td key={j} data-label=""><div className="skeleton" style={{ height: 16 }} /></td>
                ))}</tr>
              ))
            ) : filteredUsers.length === 0 ? (
              <tr><td colSpan="12" style={{ textAlign: 'center', color: 'var(--muted, #737B8C)', padding: 30 }}>
                {search.trim() ? 'No users match your search' : 'No users'}
              </td></tr>
            ) : filteredUsers.map((u, i) => (
              <tr key={u.id}>
                <td className="td-mono" data-label="ID No.">{String(i + 1).padStart(2, '0')}</td>
                <td data-label="Name">{nameFor(u.username) || '—'}</td>
                <td className="td-name" data-label="User Name">
                  <div className="um-user">
                    <span className={`um-avatar${u.role === 'admin' ? ' um-avatar--admin' : ''}`} aria-hidden>
                      {String(u.username || '?').trim().charAt(0).toUpperCase()}
                    </span>
                    <span className="um-user-name">{u.username}</span>
                  </div>
                </td>
                <td data-label="Email">{u.email && !/@local$/.test(u.email) ? u.email : '—'}</td>
                <td data-label="Partners">
                  {u.role === 'admin' ? <span className="reporting-sub">All</span> : (() => {
                    const names = partnerIdsFor(u.username).map((id) => partnerNameById.get(id)).filter(Boolean);
                    return names.length
                      ? (
                        <div className="um-chip-row">
                          {partnerIdsFor(u.username).filter((id) => partnerNameById.get(id)).map((id) => (
                            <button
                              key={id}
                              type="button"
                              className="um-chip um-chip--btn"
                              title="View apps in this partner"
                              onClick={() => setPartnerViewId(id)}
                            >
                              {partnerNameById.get(id)}
                            </button>
                          ))}
                        </div>
                      )
                      : '—';
                  })()}
                </td>
                <td data-label="Networks">
                  {u.role === 'admin' ? (
                    <span className="reporting-sub">All</span>
                  ) : (
                    <span title={(u.networkNames || []).join(', ') || u.networkCode || ''}>
                      {(Array.isArray(u.networkNames) && u.networkNames.length)
                        ? u.networkNames.join(', ')
                        : (u.networkName || u.networkCode || '—')}
                    </span>
                  )}
                </td>
                <td data-label="Role">
                  <span className={`role-badge ${u.role === 'admin' ? 'admin' : 'child'}`}>
                    {u.role === 'admin' ? 'Admin' : u.permissions?.canManageUsers ? 'Sub-admin' : 'Domain User'}
                  </span>
                </td>
                <td data-label="App Stack">
                  {u.role === 'admin' ? <span className="reporting-sub">All</span> : (() => {
                    const apps = allAppsForUser(u);
                    if (!apps.length) return '—';
                    return (
                      <button
                        type="button"
                        className="um-chip-row um-apps-btn"
                        title="View all apps"
                        onClick={() => setAppsViewUser(u)}
                      >
                        {apps.slice(0, 2).map((a) => <span key={a.key} className="um-chip">{a.label}</span>)}
                        {apps.length > 2 && <span className="um-chip">+{apps.length - 2}</span>}
                      </button>
                    );
                  })()}
                </td>
                <td data-label="Password">
                  <DomainUserPasswordCell
                    user={u}
                    onResetPassword={handleResetPassword}
                    resetting={resettingUserId === u.id}
                  />
                </td>
                <td data-label="Permissions">
                  <div className="perm-badge-row">
                    {permissionBadgeList(u).map((b) => (
                      <span key={b.label} className={`perm-badge perm-badge-${b.type}`}>{b.label}</span>
                    ))}
                  </div>
                </td>
                <td data-label="Scope" className="td-domains">{formatUserScope(u)}</td>
                <td data-label="Actions">
                  <div className="row-actions">
                    <button className="link-action um-act" onClick={() => openEdit(u)} title="Edit user" aria-label="Edit user"><Pencil size={15} aria-hidden /><span className="um-act-label">Edit User</span></button>
                    <button className="link-action um-act" onClick={() => openChannels(u)} title="Edit channels" aria-label="Edit channels"><ListChecks size={15} aria-hidden /><span className="um-act-label">Edit Channels</span></button>
                    <button
                      className="link-action um-act danger"
                      aria-label="Delete user"
                      onClick={() => handleDelete(u)}
                      disabled={u.id === currentUserId}
                      title={u.id === currentUserId ? 'You cannot delete yourself' : 'Delete user'}
                    ><Trash2 size={15} aria-hidden /><span className="um-act-label">Delete</span></button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {(() => {
        const partner = partners.find((p) => p.id === partnerViewId);
        const members = partner
          ? (Array.isArray(users) ? users : []).filter((u) => partnerIdsFor(u.username).includes(partner.id))
          : [];
        const apps = partner ? partnerApps(partner.id) : [];
        return (
          <Modal
            open={!!partner}
            onClose={() => setPartnerViewId(null)}
            title={partner ? `Partner: ${partner.name}` : 'Partner'}
            footer={<Button variant="secondary" onClick={() => setPartnerViewId(null)}>Close</Button>}
            width={980}
          >
            <p className="form-note">
              {members.length} user{members.length === 1 ? '' : 's'} · {apps.length} app{apps.length === 1 ? '' : 's'}
            </p>
            {apps.length === 0 ? (
              <p className="form-note">No apps found for this partner.</p>
            ) : (
              <PartnerAppsTable apps={apps} />
            )}
          </Modal>
        );
      })()}

      {(() => {
        const u = appsViewUser;
        const groups = u
          ? [
            ...partnerIdsFor(u.username)
              .filter((id) => partnerNameById.get(id))
              .map((id) => ({ title: partnerNameById.get(id), apps: partnerApps(id) })),
            { title: 'Assigned directly', apps: appsOf(u).map(appEntry) },
          ].filter((g) => g.apps.length)
          : [];
        return (
          <Modal
            open={!!u}
            onClose={() => setAppsViewUser(null)}
            title={u ? `Apps — ${u.username}` : 'Apps'}
            footer={<Button variant="secondary" onClick={() => setAppsViewUser(null)}>Close</Button>}
            width={980}
          >
            {groups.map((g) => (
              <div key={g.title} style={{ marginBottom: 14 }}>
                <p className="form-note"><strong>{g.title}</strong> · {g.apps.length} app{g.apps.length === 1 ? '' : 's'}</p>
                <PartnerAppsTable apps={g.apps} />
              </div>
            ))}
          </Modal>
        );
      })()}

      <UserFormModal
        open={formOpen}
        onClose={() => setFormOpen(false)}
        onSave={handleSaveForm}
        saving={saving}
        error={formError}
        user={editingUser}
        domains={domains}
        domainsLoading={domainsLoading}
        catalogLoading={catalogLoading}
        catalogRows={catalogRows}
        catalogLists={catalogLists}
        adsAccountOptions={adsAccountOptions}
        adsAccountsLoading={adsAccountsLoading}
        networks={networks}
        subAdmin={subAdmin}
      />

      <EditChannelsModal
        open={!!channelsUser}
        onClose={() => setChannelsUser(null)}
        onSave={handleSaveChannels}
        saving={saving}
        error={formError}
        user={channelsUser}
        domains={domains}
        domainsLoading={domainsLoading}
        catalogLoading={catalogLoading}
        catalogRows={catalogRows}
        catalogLists={catalogLists}
        adsAccountOptions={adsAccountOptions}
        adsAccountsLoading={adsAccountsLoading}
      />
    </div>
  );
}
