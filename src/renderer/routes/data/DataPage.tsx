import { NavLink, Outlet } from 'react-router';
import { DATA_TABS, TEST_IDS } from '../../../shared/testids';
import './data.css';

/** Getting data in: the open-database catalog, the import wizard, import history, libraries. */
export function DataPage() {
  return (
    <section className="screen dat-screen">
      <h1 data-testid={TEST_IDS.routeTitle}>Data</h1>
      <nav className="tabs" aria-label="Data">
        {DATA_TABS.map((t) => (
          <NavLink
            key={t.path}
            to={t.path}
            className={({ isActive }) => (isActive ? 'tab dat-tab dat-tab-active' : 'tab dat-tab')}
            data-testid={TEST_IDS.dataTab(t.path)}
          >
            {t.label}
          </NavLink>
        ))}
      </nav>
      <div className="dat-body">
        <Outlet />
      </div>
    </section>
  );
}
