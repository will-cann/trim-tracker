import { useAuth } from '../../contexts/authContext';
import { navigate } from '../../lib/publicRouter';
import { saveTrialIntent, type TrialIntent } from '../../services/billingApi';
import { TRIAL_DAYS } from '../../../shared/billing/plans';

export type TrialIntentInput = Omit<TrialIntent, 'savedAt'>;

const DEFAULT_INTENT: TrialIntentInput = { planCode: 'workspace_monthly', metrcSeats: 0 };

/**
 * The one self-serve entry point for the public site. Records what the visitor
 * picked (plan, seats) so the onboarding wizard can echo it back, then opens
 * Auth0 on the sign-up screen. A signed-in visitor is sent straight to the app.
 */
export function useStartTrial() {
  const { user, signup } = useAuth();

  const startTrial = (intent: TrialIntentInput = DEFAULT_INTENT) => {
    saveTrialIntent(intent);
    if (user) {
      navigate('/');
      return;
    }
    signup();
  };

  return {
    startTrial,
    signedIn: Boolean(user),
    ctaLabel: user ? 'Open your workspace' : 'Start free',
    ctaLabelLong: user ? 'Open your workspace' : `Start ${TRIAL_DAYS}-day free trial — no card needed`,
  };
}
