import type { HostStatus, ProgressRow } from '../core/messages';
import type { Account, AccountId } from '../core/model';
import { accountKey } from '../core/model';
import { allHosts, hostStatuses, selections, servers } from '../core/settings';

/** Live view of the stored accounts and of the choice made for the account that is posting. */
export class PickerState {
  hosts = $state<string[]>([]);
  statuses = $state<Record<string, HostStatus>>({});
  chosen = $state<Record<string, string[]>>({});
  active = $state<AccountId>();

  get accounts(): Account[] {
    const own = this.active && accountKey(this.active);
    return this.hosts.flatMap((host) => {
      const status = this.statuses[host];
      return status && 'accounts' in status
        ? status.accounts.filter((account) => accountKey(account) !== own)
        : [];
    });
  }

  get selected(): Account[] {
    const keys = this.active ? (this.chosen[accountKey(this.active)] ?? []) : [];
    return this.accounts.filter((account) => keys.includes(accountKey(account)));
  }

  async load() {
    const refreshHosts = async () => {
      this.hosts = (await allHosts()).map(({ host }) => host);
    };
    await refreshHosts();
    this.statuses = await hostStatuses.getValue();
    this.chosen = await selections.getValue();
    servers.watch(refreshHosts);
    hostStatuses.watch((value) => {
      this.statuses = value;
    });
    selections.watch((value) => {
      this.chosen = value;
    });
  }

  async toggle(account: Account) {
    if (!this.active) return;
    const key = accountKey(account);
    const current = this.selected.map(accountKey);
    const next = current.includes(key) ? current.filter((other) => other !== key) : [...current, key];
    this.chosen = { ...this.chosen, [accountKey(this.active)]: next };
    await selections.setValue($state.snapshot(this.chosen));
  }
}

export class ProgressState {
  rows = $state<ProgressRow[]>([]);
  errors = $state<string[]>([]);

  update(row: ProgressRow) {
    const index = this.rows.findIndex((other) => other.job === row.job);
    if (index >= 0) this.rows[index] = row;
    else this.rows.push(row);
  }

  clear() {
    this.rows = this.rows.filter((row) => row.state === 'running');
    this.errors = [];
  }
}
