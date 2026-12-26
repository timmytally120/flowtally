import { Fragment, type ReactNode } from 'react';
import { HashRouter, Navigate, Route, Routes } from 'react-router';
import { ROUTES } from '../shared/testids';
import { NavBar } from './components/NavBar';
import { ScreenErrorBoundary } from './components/ScreenErrorBoundary';
import { StatusBar } from './components/StatusBar';
import { ToastProvider } from './components/Toasts';
import { TopBar } from './components/TopBar';
import { AppStateProvider, useAppState } from './lib/app-state';
import { AssistantPage } from './routes/assistant/AssistantPage';
import { CalculationsPage } from './routes/calculate/CalculationsPage';
import { SetupEditor } from './routes/calculate/SetupEditor';
import { CatalogPage } from './routes/data/catalog/CatalogPage';
import { DataPage } from './routes/data/DataPage';
import { HistoryPage } from './routes/data/history/HistoryPage';
import { ImportDetail } from './routes/data/history/ImportDetail';
import { ImportWizard } from './routes/data/import/ImportWizard';
import { LibrariesPage } from './routes/data/libraries/LibrariesPage';
import { ExplorerHome } from './routes/explorer/ExplorerHome';
import { ExplorerPage } from './routes/explorer/ExplorerPage';
import { MethodDetail } from './routes/methods/MethodDetail';
import { MethodsPage } from './routes/methods/MethodsPage';
import { DatabaseParametersEditor, ParametersEditor } from './routes/process/ParametersEditor';
import { GoalScopeEditor } from './routes/project/GoalScopeEditor';
import { InterpretationEditor } from './routes/project/InterpretationEditor';
import { ProjectLibrariesEditor } from './routes/project/ProjectLibrariesEditor';
import { ProcessEditor } from './routes/process/ProcessEditor';
import { ResultsPage } from './routes/results/ResultsPage';
import { ResultView } from './routes/results/ResultView';
import { SettingsPage } from './routes/settings/SettingsPage';
import { StageEditor } from './routes/stages/StageEditor';

const DEFAULT_PATH = `/${ROUTES[0].path}`;

/** Remounts every screen when another database is opened, so no editor keeps the old one's data. */
function DbScoped({ children }: { children: ReactNode }) {
  const { versions } = useAppState();
  return <Fragment key={versions.db}>{children}</Fragment>;
}

// HashRouter because the packaged app is loaded over file://.
export function App() {
  return (
    <ToastProvider>
      <AppStateProvider>
        <HashRouter>
          <div className="app-frame">
            <TopBar />
            <NavBar />
            <main className="app-main">
              <DbScoped>
                <ScreenErrorBoundary>
                  <Routes>
                    <Route index element={<Navigate to={DEFAULT_PATH} replace />} />
                    <Route path="explorer" element={<ExplorerPage />}>
                      <Route index element={<ExplorerHome />} />
                      <Route path="process/new" element={<ProcessEditor />} />
                      <Route path="process/:id" element={<ProcessEditor />} />
                      <Route path="stage/new" element={<StageEditor />} />
                      <Route path="stage/:id" element={<StageEditor />} />
                      <Route path="parameters/:libraryId" element={<ParametersEditor />} />
                      <Route path="database-parameters" element={<DatabaseParametersEditor />} />
                      <Route path="goal-scope/:libraryId" element={<GoalScopeEditor />} />
                      <Route
                        path="project-libraries/:libraryId"
                        element={<ProjectLibrariesEditor />}
                      />
                      <Route path="interpretation/:libraryId" element={<InterpretationEditor />} />
                    </Route>
                    <Route path="methods" element={<MethodsPage />}>
                      <Route path=":id" element={<MethodDetail />} />
                    </Route>
                    <Route path="calculations" element={<CalculationsPage />}>
                      <Route path="setup/new" element={<SetupEditor />} />
                      <Route path="setup/:id" element={<SetupEditor />} />
                    </Route>
                    <Route path="results" element={<ResultsPage />} />
                    <Route path="results/:calcId" element={<ResultView />} />
                    <Route path="data" element={<DataPage />}>
                      <Route index element={<Navigate to="catalog" replace />} />
                      <Route path="catalog" element={<CatalogPage />} />
                      <Route path="import" element={<ImportWizard />} />
                      <Route path="history" element={<HistoryPage />}>
                        <Route path=":id" element={<ImportDetail />} />
                      </Route>
                      <Route path="libraries" element={<LibrariesPage />} />
                    </Route>
                    <Route path="assistant" element={<AssistantPage />} />
                    <Route path="settings" element={<SettingsPage />} />
                    <Route path="*" element={<Navigate to={DEFAULT_PATH} replace />} />
                  </Routes>
                </ScreenErrorBoundary>
              </DbScoped>
            </main>
            <StatusBar />
          </div>
        </HashRouter>
      </AppStateProvider>
    </ToastProvider>
  );
}
