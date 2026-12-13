import AppRoutes from "./routes/appRouters.jsx";
import { AuthProvider } from "./context/AuthContext.jsx";

function App() {
    return (
        <AuthProvider>
            <AppRoutes />
        </AuthProvider>
    );
}

export default App;