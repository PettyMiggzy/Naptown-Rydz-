import { Linking } from 'react-native';
import { BRAND } from '../brand';

/** Opens the phone's mail app to Crüz support (support@gocruz.app forwards to the team). */
export function supportMailto(subject: string, body = ''): string {
  return `mailto:${BRAND.supportEmail}?subject=${encodeURIComponent(subject)}${body ? `&body=${encodeURIComponent(body)}` : ''}`;
}

export async function contactSupport(subject: string, body = ''): Promise<void> {
  await Linking.openURL(supportMailto(subject, body));
}
