import React from 'react';
import type { PublicRoute } from '../../lib/publicRouter';
import { BlogIndex } from '../Blog/BlogIndex';
import { BlogPostPage } from '../Blog/BlogPostPage';
import { DemoRequestPage } from './DemoRequestPage';
import { PricingPage } from './PricingPage';
import { TermsPage } from './TermsPage';
import { PrivacyPage } from './PrivacyPage';
import { RefundPolicyPage } from './RefundPolicyPage';
import { ContactPage } from './ContactPage';

/**
 * Renders a matched public route. Public pages are reachable whether or not
 * the visitor is signed in — they are the marketing site, not the app.
 */
export const PublicSite: React.FC<{ route: NonNullable<PublicRoute> }> = ({ route }) => {
  switch (route.kind) {
    case 'blog-index':
      return <BlogIndex />;
    case 'blog-post':
      return <BlogPostPage slug={route.slug} />;
    case 'demo':
      return <DemoRequestPage />;
    case 'pricing':
      return <PricingPage />;
    case 'contact':
      return <ContactPage />;
    case 'legal':
      switch (route.page) {
        case 'terms':
          return <TermsPage />;
        case 'privacy':
          return <PrivacyPage />;
        case 'refunds':
          return <RefundPolicyPage />;
      }
  }
};
