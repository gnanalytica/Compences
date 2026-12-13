'use client';

import { MessageCircle, Phone } from 'lucide-react';
import { telLink, whatsappLink } from '@compences/core';
import { buttonClass } from '@/components/ui/button';
import { recordEnquiry } from '../actions';

/**
 * Call and WhatsApp, still plain links: the tap opens the phone or WhatsApp
 * straight away, as it always did. Alongside it the tap is noted (1213.0100),
 * without waiting and without anything on this page changing, so the seller
 * can see how many neighbours got in touch and this neighbour can be asked,
 * a few days on, how it went. What is said stays on the phone.
 */
export function ContactButtons({
  listingId,
  phone,
  onWhatsapp,
  enquiryText,
}: {
  listingId: string;
  phone: string;
  onWhatsapp: boolean;
  enquiryText: string;
}) {
  const note = (channel: 'call' | 'whatsapp') => () => {
    void recordEnquiry(listingId, channel).catch(() => undefined);
  };

  return (
    <div className="border-border-base flex flex-wrap items-center gap-2 border-t pt-4">
      <a href={telLink(phone)} onClick={note('call')} className={buttonClass('primary', 'md')}>
        <Phone className="size-4" aria-hidden="true" />
        Call
      </a>
      {onWhatsapp ? (
        <a
          href={whatsappLink(phone, enquiryText)}
          onClick={note('whatsapp')}
          target="_blank"
          rel="noopener noreferrer"
          className={buttonClass('secondary', 'md')}
        >
          <MessageCircle className="size-4" aria-hidden="true" />
          WhatsApp
        </a>
      ) : null}
      <span className="text-ink-subtle font-mono text-xs">{phone}</span>
    </div>
  );
}
