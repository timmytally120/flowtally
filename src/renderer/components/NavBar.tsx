import { NavLink } from 'react-router';
import { APP_NAME } from '../../shared/app-info';
import { ROUTES, TEST_IDS } from '../../shared/testids';

export function NavBar() {
  return (
    <nav className="nav" data-testid={TEST_IDS.nav} aria-label="Main">
      <div className="nav-header">{APP_NAME}</div>
      <ul className="nav-list">
        {ROUTES.map((route) => (
          <li key={route.path}>
            <NavLink
              to={`/${route.path}`}
              className={({ isActive }) => (isActive ? 'nav-link nav-link-active' : 'nav-link')}
              data-testid={TEST_IDS.navItem(route.path)}
            >
              {route.label}
            </NavLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}
