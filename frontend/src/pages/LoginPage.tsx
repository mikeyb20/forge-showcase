import { AuthPageLayout } from '../components/auth/AuthPageLayout.tsx';
import { LoginForm } from '../components/auth/LoginForm.tsx';

export function LoginPage() {
  return (
    <AuthPageLayout>
      <LoginForm />
    </AuthPageLayout>
  );
}
