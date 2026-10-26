import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { lazy, StrictMode, Suspense, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, Navigate, RouterProvider } from 'react-router';
import { AppLayout } from './app/AppLayout.tsx';
import { SessionProvider, useSession } from './app/session.tsx';
import { Spinner } from './components/ui/primitives.tsx';
import './index.css';

const LoginPage = lazy(() => import('./pages/LoginPage.tsx'));
const DashboardPage = lazy(() => import('./pages/DashboardPage.tsx'));
const ActivityPage = lazy(() => import('./pages/ActivityPage.tsx'));
const SleepPage = lazy(() => import('./pages/SleepPage.tsx'));
const HeartPage = lazy(() => import('./pages/HeartPage.tsx'));
const BodyPage = lazy(() => import('./pages/BodyPage.tsx'));
const NutritionPage = lazy(() => import('./pages/NutritionPage.tsx'));
const TrainingPage = lazy(() => import('./pages/TrainingPage.tsx'));
const ExercisePage = lazy(() => import('./pages/ExercisePage.tsx'));
const NormsPage = lazy(() => import('./pages/NormsPage.tsx'));
const ExperimentsPage = lazy(() => import('./pages/ExperimentsPage.tsx'));
const InsightsPage = lazy(() => import('./pages/InsightsPage.tsx'));
const JournalPage = lazy(() => import('./pages/JournalPage.tsx'));
const SourcesPage = lazy(() => import('./pages/SourcesPage.tsx'));
const SettingsPage = lazy(() => import('./pages/SettingsPage.tsx'));

function RequireAuth({ children }: { children: ReactNode }) {
  const { ready, mode } = useSession();
  if (!ready) return <Spinner />;
  if (!mode) return <Navigate to="/login" replace />;
  return <>{children}</>;
}

const page = (el: ReactNode) => <Suspense fallback={<Spinner />}>{el}</Suspense>;

const router = createBrowserRouter([
  { path: '/login', element: page(<LoginPage />) },
  {
    element: (
      <RequireAuth>
        <AppLayout />
      </RequireAuth>
    ),
    children: [
      { index: true, element: page(<DashboardPage />) },
      { path: 'activity', element: page(<ActivityPage />) },
      { path: 'sleep', element: page(<SleepPage />) },
      { path: 'heart', element: page(<HeartPage />) },
      { path: 'body', element: page(<BodyPage />) },
      { path: 'nutrition', element: page(<NutritionPage />) },
      { path: 'training', element: page(<TrainingPage />) },
      { path: 'training/exercise/:name', element: page(<ExercisePage />) },
      { path: 'norms', element: page(<NormsPage />) },
      { path: 'experiments', element: page(<ExperimentsPage />) },
      { path: 'insights', element: page(<InsightsPage />) },
      { path: 'journal', element: page(<JournalPage />) },
      { path: 'sources', element: page(<SourcesPage />) },
      { path: 'settings', element: page(<SettingsPage />) },
    ],
  },
  { path: '*', element: <Navigate to="/" replace /> },
]);

const queryClient = new QueryClient({
  defaultOptions: { queries: { refetchOnWindowFocus: false, retry: 1 } },
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <SessionProvider>
        <RouterProvider router={router} />
      </SessionProvider>
    </QueryClientProvider>
  </StrictMode>,
);
