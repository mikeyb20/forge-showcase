import { AvatarUpload } from '../profile/AvatarUpload.tsx';
import { ProfileEditor } from '../profile/ProfileEditor.tsx';
import { PasswordChangeForm } from '../profile/PasswordChangeForm.tsx';
import { ApiTokensSection } from './ApiTokensSection.tsx';
import { TwoStepSection } from './TwoStepSection.tsx';

/**
 * Settings > Account (fix item 56): the avatar sits inside the profile card, beside its heading,
 * instead of in a card of its own. Then the password, two-step login and the API tokens.
 */
export function AccountTab() {
  return (
    <div className="space-y-8">
      <section
        className="bg-surface-secondary rounded-lg border border-border-default p-6"
        aria-labelledby="account-heading"
        data-testid="account-card"
      >
        <div className="flex items-center gap-4 mb-4">
          <AvatarUpload compact />
          <div className="min-w-0">
            <h3 id="account-heading" className="text-lg font-medium text-text-primary">
              Account
            </h3>
            <p className="text-xs text-text-muted">Click the picture to change it</p>
          </div>
        </div>
        <ProfileEditor title={false} />
      </section>
      <div className="bg-surface-secondary rounded-lg border border-border-default p-6">
        <PasswordChangeForm />
      </div>
      <TwoStepSection />
      <ApiTokensSection />
    </div>
  );
}
