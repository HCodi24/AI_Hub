// One build per component. Bounding boxes only rule out contact; they never prove it.
extern "C" bool mutis_contacts(const double* const* programs,const size_t* sizes,size_t n,
                               double* bounds,uint8_t* contacts,double* gaps,const double* fits,
                               size_t count,FitResult* results,double* volumes) noexcept {
    try {
        std::vector<TopoDS_Shape> shapes(n);
        std::vector<Bnd_Box> boxes(n);
        size_t budget=512;
        std::vector<gp_Ax1> axes(count);
        std::vector<std::vector<size_t>> hinges(n);
        std::vector<std::vector<FitCut>> cuts(n);
        std::vector<std::vector<StepSolid>> stepSolids(n);
        for(size_t k=0;k<count;k++){
            auto f=fits+7*k;
            if(f[3]==5) hinges.at(size_t(f[0])).push_back(k);
            if(f[3]==1) for(size_t bit=0;bit<32;bit++)
                if(uint32_t(f[6]) & (1u<<bit)) cuts.at(size_t(f[0])).push_back(FitCut{bit+1});
            if(f[2]>0) cuts.at(size_t(f[1])).push_back(FitCut{size_t(f[2])});
        }
        for(size_t i=0;i<n;++i){
            BuildFailure failure;
            if(!makePart(programs[i],sizes[i],shapes[i],failure,&cuts[i],
                         hinges[i].empty()?nullptr:&stepSolids[i])) return false;
            BRepBndLib::AddOptimal(shapes[i],boxes[i],false,false);
            auto b=bounds+6*i;
            boxes[i].Get(b[0],b[1],b[2],b[3],b[4],b[5]);
            for(size_t j=0;j<i;++j){
                if(boxes[i].Distance(boxes[j])>0.05 && gaps[i*n+j]<0) continue;
                BRepExtrema_DistShapeShape dist(shapes[i],shapes[j]);
                if(!dist.IsDone()) return false;
                gaps[i*n+j]=gaps[j*n+i]=dist.Value();
                if(dist.Value()>0.05 && !dist.InnerSolution()) continue;
                auto a=bounds+6*j;
                bool possible=true;
                for(int k=0;k<3;++k)
                    if(std::min(a[k+3],b[k+3])-std::max(a[k],b[k])<=1e-6) possible=false;
                const double volume=possible ? commonVolume(shapes[i],shapes[j]) : 0;
                if(!std::isfinite(volume) || volume<0) return false;
                volumes[i*n+j]=volumes[j*n+i]=volume;
                contacts[i*n+j]=contacts[j*n+i]=volume>1e-6 ? 2 : 1;
            }
        }
        for(size_t k=0;k<count;k++){
            auto f=fits+7*k;
            size_t i=size_t(f[0]),j=size_t(f[1]);
            double gap=gaps[i*n+j];
            results[k].gap=gap;
            const bool slide=f[3]>=6 && f[3]<=8;
            if((f[3]==1 || slide) && gap+1e-6+coordRounding(f[5])<f[5]) {results[k].reason=6;results[k].status=2;continue;}
            if(f[3]==0){results[k].reason=2;results[k].status=gap<=0.05?1:2;continue;}
            for(const auto& cut:cuts[j]) if(cut.step==size_t(f[2])){
                auto& result=results[k];
                try {
                    result.status=measureFit(cut,shapes[j],shapes[i],slide?2:int(f[3]),f[4],gap,f[5],result,axes[k],
                        cuts[i],f[3]==1?uint32_t(f[6]):0);
                    if(slide && result.status==1){
                        gp_Ax1 path(gp::Origin(),f[3]==6?gp::DX():f[3]==7?gp::DY():gp::DZ());
                        result.forward.status=checkTravel(i,path,f[6],shapes,boxes,result.forward,budget,&result,j,f[5]);
                        result.status=result.forward.status;
                    }
                } catch(...) {result.status=0;}
                break;
            }
        }
        // A rigid leaf has one axis. Opposite sketch normals reverse the sign of travel.
        for(size_t i=0;i<n;i++){
            const auto& group=hinges[i];
            if(group.empty() || std::any_of(group.begin(),group.end(),[&](size_t k){return results[k].status!=1;})) continue;
            size_t first=group.front();
            const auto& axis=axes[first];
            const double degrees=fits[7*first+6];
            bool aligned=true;
            for(auto k:group){
                double dot=axis.Direction().Dot(axes[k].Direction());
                gp_Vec delta(axis.Location(),axes[k].Location());
                if(std::abs(dot)<0.99999999 || delta.Crossed(gp_Vec(axis.Direction())).Magnitude()>0.05 ||
                   std::abs(degrees-(dot<0?-1:1)*fits[7*k+6])>1e-6) aligned=false;
            }
            if(!aligned){
                for(auto k:group){results[k].reason=7;results[k].status=2;}
                continue;
            }
            TravelHit forward{},reverse{};
            try {
                forward.status=checkTravel(i,axis,degrees,shapes,boxes,forward,budget,nullptr,0,0,&stepSolids[i]);
                if(forward.status) reverse.status=checkTravel(i,axis,-degrees,shapes,boxes,reverse,budget);
            } catch(...) { /* Unmeasured travel remains unknown. */ }
            for(auto k:group){
                auto& r=results[k];
                r.status=forward.status;
                r.forward=forward;
                r.reverse=reverse;
                if(axis.Direction().Dot(axes[k].Direction())<0){
                    r.forward.angle*=-1;
                    r.reverse.angle*=-1;
                }
            }
        }
        return true;
    } catch (...) {return false;}
}
extern "C" double mutis_overlap(const double* a,size_t na,const double* b,size_t nb) noexcept {
    try {
        TopoDS_Shape left,right;
        BuildFailure failure;
        if(!makePart(a,na,left,failure) || !makePart(b,nb,right,failure)) return -1;
        return commonVolume(left,right);
    } catch (...) {return -1;}
}
