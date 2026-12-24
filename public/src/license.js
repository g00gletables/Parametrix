// License boundary reserved for a future licensing/activation module.
// MVP intentionally works offline and does not require a license server.
// Future implementation should verify a signed license locally and optionally
// perform online activation/revocation without moving production calculations
// to a remote server.

export const licenseState = {
  mode: 'development',
  status: 'active',
  reason: 'MVP: local development mode'
};

export function canCalculate() {
  return licenseState.status === 'active';
}
