import { AuthPageLayout } from '../components/auth/AuthPageLayout.tsx';
import { SignupForm } from '../components/auth/SignupForm.tsx';

export function SignupPage() {
  return (
    <AuthPageLayout>
      <SignupForm />
    </AuthPageLayout>
  );
}
