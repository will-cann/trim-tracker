import React, { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { useAuth0, Auth0Provider, type AppState } from '@auth0/auth0-react';
import { apiService } from '../services/apiService';
import { readTrialIntent } from '../services/billingApi';
import type { UserProfile } from '../types/definitions';

const DEV_BYPASS = import.meta.env.VITE_DEV_BYPASS_AUTH === 'true';

/** Fired after the Auth0 callback when the sign-in started on a deep link; `detail.path` is that link. */
export const AUTH_RETURN_EVENT = 'neurocann:auth-return';

/**
 * Auth0's redirect_uri is the site origin, so a signed-out visitor who opened
 * `/settings?section=billing` (402 upgradePath, dunning email) would land on
 * `/` after login. Only the Settings deep link is carried through; public
 * pages (/pricing, /demo) intentionally return to the app root.
 */
function deepLinkToRestore(): string | undefined {
    const { pathname, search } = window.location;
    return pathname === '/settings' ? `${pathname}${search}` : undefined;
}

function restoreDeepLink(appState?: AppState): void {
    const returnTo = typeof appState?.returnTo === 'string' ? appState.returnTo : null;
    if (!returnTo || !returnTo.startsWith('/') || returnTo.startsWith('//')) {
        window.history.replaceState({}, '', window.location.pathname);
        return;
    }
    window.history.replaceState({}, '', returnTo);
    window.dispatchEvent(new CustomEvent(AUTH_RETURN_EVENT, { detail: { path: returnTo } }));
}

interface User {
    id: string;
    email: string;
    /** What to show for this person: the profile's display name when set, else Auth0's name. */
    name?: string;
    role?: string;
    departments?: string[];
    /** What to show: the profile picture stored in NeuroCann when set, else Auth0's. */
    picture?: string;
    title?: string;
    companyName?: string;
}

interface AuthContextType {
    user: User | null;
    loading: boolean;
    login: () => void;
    /** Auth0 Universal Login opened on the sign-up screen (self-serve trial entry). */
    signup: () => void;
    logout: () => void;
    getToken: () => Promise<string | null>;
    /** Settings → Profile data (null until loaded or when the server has no profile endpoint). */
    profile: UserProfile | null;
    profileLoading: boolean;
    /** Push a freshly saved profile into the header/menu without a reload. */
    applyProfile: (profile: UserProfile) => void;
    refreshProfile: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

/** Loads Settings → Profile once a token is available; failures leave Auth0's name/picture in place. */
function useProfile(subject: string | undefined) {
    const [loaded, setLoaded] = useState<{ subject: string; profile: UserProfile | null }>();
    const request = React.useRef(0);
    const applyProfile = useCallback((profile: UserProfile) => {
        request.current++;
        if (subject) setLoaded({ subject, profile });
    }, [subject]);
    const refreshProfile = useCallback(async () => {
        const seq = ++request.current;
        if (!subject) return;
        try {
            const profile = await apiService.getProfile();
            if (seq === request.current) applyProfile(profile);
        } catch {
            // Older server or network hiccup: Auth0's identity is still shown.
            if (seq === request.current) setLoaded(prev => prev?.subject === subject ? prev : { subject, profile: null });
        }
    }, [subject, applyProfile]);
    useEffect(() => {
        void refreshProfile();
    }, [refreshProfile]);
    return {
        profile: loaded && loaded.subject === subject ? loaded.profile : null,
        profileLoading: Boolean(subject && loaded?.subject !== subject),
        applyProfile, refreshProfile,
    };
}

/** Layer the app's profile (display name, picture, title, company) over the identity provider's. */
function withProfile(base: User, profile: UserProfile | null): User {
    if (!profile) return base;
    return {
        ...base,
        role: profile.role,
        departments: profile.departments ?? base.departments,
        name: profile.displayName || base.name || profile.name || undefined,
        picture: profile.avatarUrl || base.picture,
        title: profile.title || undefined,
        companyName: profile.company.name,
    };
}

// Dev bypass provider — skips Auth0 entirely and uses a mock user
const DevBypassProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
    useEffect(() => {
        // Set a dummy token — backend will also bypass auth when DEV_BYPASS_AUTH=true
        apiService.setAuthToken('dev-bypass-token');
    }, []);
    // Declared after the token effect, so its fetch runs once the token is set.
    const { profile: stored, profileLoading, applyProfile, refreshProfile } = useProfile('dev');

    // VITE_DEV_BYPASS_ROLE / VITE_DEV_BYPASS_DEPARTMENTS (comma list) try the
    // role-based sidebar as someone other than the seed admin, e.g.
    // `VITE_DEV_BYPASS_ROLE=technician VITE_DEV_BYPASS_DEPARTMENTS=cultivation`.
    const role = import.meta.env.VITE_DEV_BYPASS_ROLE;
    const departments = String(import.meta.env.VITE_DEV_BYPASS_DEPARTMENTS ?? '').split(',').map(s => s.trim()).filter(Boolean);
    const profile = stored && (role || departments.length)
        ? { ...stored, role: role || stored.role, departments }
        : stored;
    const user: User = withProfile({
        id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        email: 'admin@greenvalley.com',
        name: 'Sarah Martinez',
        role: role || 'admin',
        departments,
    }, profile);

    return (
        <AuthContext.Provider value={{
            user,
            loading: false,
            login: () => console.log('Dev bypass: login skipped'),
            signup: () => console.log('Dev bypass: signup skipped'),
            logout: () => console.log('Dev bypass: logout skipped'),
            getToken: async () => 'dev-bypass-token',
            profile,
            profileLoading,
            applyProfile,
            refreshProfile,
        }}>
            {children}
        </AuthContext.Provider>
    );
};

export const AuthProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
    const {
        user: auth0User,
        isAuthenticated,
        isLoading,
        loginWithRedirect,
        logout: auth0Logout,
        getAccessTokenSilently
    } = useAuth0();

    const [readySubject, setReadySubject] = React.useState<string>();
    const tokenReady = !!readySubject && readySubject === auth0User?.sub;
    const [dbRole, setDbRole] = React.useState<string | undefined>();
    const [dbDepartments, setDbDepartments] = React.useState<string[]>([]);
    const { profile, profileLoading, applyProfile, refreshProfile } = useProfile(isAuthenticated && tokenReady ? auth0User?.sub : undefined);

    const login = () => {
        loginWithRedirect({ appState: { returnTo: deepLinkToRestore() } });
    };

    const signup = () => {
        loginWithRedirect({ appState: { returnTo: deepLinkToRestore() }, authorizationParams: { screen_hint: 'signup' } });
    };

    const logout = () => {
        auth0Logout({ logoutParams: { returnTo: window.location.origin } });
    };

    const getToken = useCallback(async (isCurrent: () => boolean = () => true): Promise<string | null> => {
        try {
            const token = await getAccessTokenSilently();
            if (isCurrent()) apiService.setAuthToken(token);
            return token;
        } catch (error) {
            console.error('Error getting Auth0 token:', error);
            if (isCurrent()) apiService.setAuthToken(null);
            return null;
        }
    }, [getAccessTokenSilently]);

    useEffect(() => {
        let cancelled = false;
        if (isAuthenticated && !isLoading) {
            getToken(() => !cancelled).then(async token => {
                if (cancelled) return;
                setDbRole(undefined);
                setDbDepartments([]);
                // Let sync-user provision the member before other authenticated
                // reads race to create the same account on first sign-in.
                // Sync Auth0 profile info to backend and get DB role/departments.
                // The pricing page's plan choice rides along so the new
                // workspace's billing row remembers it (plan §9.2).
                if (token && (auth0User?.name || auth0User?.email)) {
                    const trialIntent = readTrialIntent();
                    await apiService.syncUser({
                        name: auth0User.name,
                        email: auth0User.email,
                        ...(trialIntent ? { trialIntent: { planCode: trialIntent.planCode, metrcSeats: trialIntent.metrcSeats } } : {}),
                    }).then((res) => {
                        if (cancelled) return;
                        if (res.role) setDbRole(res.role);
                        if (res.departments) setDbDepartments(res.departments);
                    }).catch(() => {});
                }
                if (!cancelled) setReadySubject(auth0User?.sub);
            });
        } else if (!isLoading) {
            apiService.setAuthToken(null);
            setReadySubject(undefined);
        }
        return () => { cancelled = true; };
    }, [isAuthenticated, isLoading, auth0User, getToken]);

    // Only expose user once the token has been fetched and set
    const user: User | null = isAuthenticated && auth0User && tokenReady ? withProfile({
        id: auth0User.sub || '',
        email: auth0User.email || '',
        name: auth0User.name,
        picture: auth0User.picture,
        role: dbRole || (auth0User['https://trimtracker.com/roles'] as string[])?.[0] || 'technician',
        departments: dbDepartments,
    }, profile) : null;

    // Show loading while Auth0 loads OR while we're fetching the token
    const loading = isLoading || (isAuthenticated && !tokenReady);

    return (
        <AuthContext.Provider value={{ user, loading, login, signup, logout, getToken, profile, profileLoading, applyProfile, refreshProfile }}>
            {children}
        </AuthContext.Provider>
    );
};

export const useAuth = () => {
    const context = useContext(AuthContext);
    if (context === undefined) {
        throw new Error('useAuth must be used within an AuthProvider');
    }
    return context;
};

// Wrapper for Auth0Provider
export const Auth0Wrapper: React.FC<{ children: ReactNode }> = ({ children }) => {
    if (DEV_BYPASS) {
        return <DevBypassProvider>{children}</DevBypassProvider>;
    }

    const domain = import.meta.env.VITE_AUTH0_DOMAIN;
    const clientId = import.meta.env.VITE_AUTH0_CLIENT_ID;
    const audience = import.meta.env.VITE_AUTH0_AUDIENCE;

    return (
        <Auth0Provider
            domain={domain}
            clientId={clientId}
            authorizationParams={{
                redirect_uri: window.location.origin,
                audience: audience,
                scope: 'openid profile email',
            }}
            onRedirectCallback={restoreDeepLink}
        >
            <AuthProvider>
                {children}
            </AuthProvider>
        </Auth0Provider>
    );
};
