export interface RegistrationFormData {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  gender: 'Male' | 'Female' | '';
  password: string;
  confirmPassword: string;
  confirmedAccuracy: boolean;
}

export const REGISTRATION_DECLARATION_TEXT =
  'I confirm that the information provided above is accurate and belongs to me and are genuine and correct..';

export const isValidEmail = (email: string): boolean => {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
};

export const isValidPhone = (phone: string): boolean => {
  const digits = phone.replace(/\D/g, '');
  return digits.length >= 7;
};

export const isValidPassword = (password: string): boolean => {
  return typeof password === 'string' && password.length >= 8;
};

export const isRegistrationFormValid = (data: RegistrationFormData): boolean => {
  if (!data.firstName.trim()) return false;
  if (!data.lastName.trim()) return false;
  if (!isValidEmail(data.email)) return false;
  if (!isValidPhone(data.phone)) return false;
  if (data.gender !== 'Male' && data.gender !== 'Female') return false;
  if (!isValidPassword(data.password)) return false;
  if (data.confirmPassword !== data.password) return false;
  if (!data.confirmedAccuracy) return false;
  return true;
};
