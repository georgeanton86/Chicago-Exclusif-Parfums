import { Switch, Route } from "wouter";
import { queryClient } from "./lib/queryClient";
import { QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import Home from "@/pages/home";
import Shop from "@/pages/shop";
import StripeCheckout from "@/pages/stripe-checkout";
import Policy from "@/pages/policy";
import FAQ from "@/pages/faq";
import Admin from "@/pages/admin";
import Private from "@/pages/private";
import "@/lib/access";
import Membership from "@/pages/membership";
import MembershipSuccess from "@/pages/membership-success";
import Member from "@/pages/member";
import NotFound from "@/pages/not-found";

function Router() {
  return (
    <Switch>
      <Route path="/" component={Home} />
      <Route path="/shop" component={Shop} />
      <Route path="/checkout" component={StripeCheckout} />
      <Route path="/policy" component={Policy} />
      <Route path="/faq" component={FAQ} />
      <Route path="/admin" component={Admin} />
      <Route path="/private" component={Private} />
      <Route path="/membership" component={Membership} />
      <Route path="/membership/success" component={MembershipSuccess} />
      <Route path="/member/:token" component={Member} />
      <Route component={NotFound} />
    </Switch>
  );
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <Toaster />
        <Router />
      </TooltipProvider>
    </QueryClientProvider>
  );
}

export default App;
