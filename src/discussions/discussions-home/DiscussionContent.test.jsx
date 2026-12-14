import { render, waitFor } from '@testing-library/react';
import { IntlProvider } from 'react-intl';
import { MemoryRouter } from 'react-router-dom';

import { initializeMockApp } from '@edx/frontend-platform';
import { AppProvider } from '@edx/frontend-platform/react';

import { initializeStore } from '../../store';
import DiscussionContent from './DiscussionContent';

const siteKey = 'test-site-key';

describe('DiscussionContent', () => {
  beforeEach(() => {
    initializeMockApp({
      authenticatedUser: {
        userId: 3,
        username: 'abc123',
        administrator: false,
        roles: [],
      },
    });
  });

  it('loads the reCAPTCHA script from www.recaptcha.net, which works where www.google.com is blocked', async () => {
    const store = initializeStore({ config: { captchaSettings: { enabled: true, siteKey } } });

    render(
      <IntlProvider locale="en">
        <AppProvider store={store} wrapWithRouter={false}>
          <MemoryRouter>
            <DiscussionContent />
          </MemoryRouter>
        </AppProvider>
      </IntlProvider>,
    );

    await waitFor(() => expect(document.getElementById('google-recaptcha-v3')).toHaveAttribute(
      'src',
      `https://www.recaptcha.net/recaptcha/enterprise.js?render=${siteKey}`,
    ));
  });
});
