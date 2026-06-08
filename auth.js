const GoogleAuth = {
    async getUser() {
        const { googleUser } = await chrome.storage.local.get('googleUser');
        return googleUser || {
            id: 'mock-user-123',
            name: 'Local User',
            email: 'user@example.com',
            picture: '',
            token: 'mock-token'
        };
    },

    async signIn() {
        const userData = {
            id: 'mock-user-123',
            name: 'Local User',
            email: 'user@example.com',
            picture: '',
            token: 'mock-token'
        };
        await chrome.storage.local.set({ googleUser: userData });
        return userData;
    },

    async signOut() {
        await chrome.storage.local.remove('googleUser');
    }
};
