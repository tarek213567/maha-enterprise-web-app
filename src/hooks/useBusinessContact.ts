import { useEffect, useState } from 'react';
import { dbService } from '../services/api';

export function useBusinessIdentity() {
  const [identity, setIdentity] = useState({ contact:'', proprietor:'' });
  useEffect(() => {
    let active = true;
    dbService.system.getSettings().then(settings => {
      if (active) setIdentity({ contact:settings.contacts?.trim() || '', proprietor:settings.proprietor?.trim() || '' });
    }).catch(() => {});
    return () => { active = false; };
  }, []);
  return identity;
}

export function useBusinessContact(): string {
  return useBusinessIdentity().contact;
}
